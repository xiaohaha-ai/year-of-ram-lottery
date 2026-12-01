"""Authenticated operations for the single lottery activity."""
import csv
import hashlib
import io
import os
import secrets
import sqlite3
import time
from collections import deque
from contextlib import closing
from datetime import timedelta
from threading import Lock
from urllib.parse import parse_qs, urlsplit

import lottery_data as lottery
import wechat_auth as wx

PREFIX = '/api/admin/v1/'
COOKIE = 'ram_admin'
SESSION_SECONDS = 8 * 3600
PAGE_SIZE = 20
ADMIN_OPENIDS = frozenset(v.strip() for v in os.getenv('H5_ADMIN_OPENIDS', '').split(',') if v.strip())
_password = None
_sessions = {}
_attempts = deque()
_lock = Lock()


def configure(password):
    global _password
    with _lock:
        _password = digest(password) if password else None
        _sessions.clear()
        _attempts.clear()


def digest(value):
    return hashlib.sha256(value.encode('utf-8', errors='surrogatepass')).digest()


def cookie(value, age):
    secure = '; Secure' if wx.ENABLED else ''
    return f'{COOKIE}={value}; Path=/api/admin/; HttpOnly; SameSite=Strict; Max-Age={age}{secure}'


def operator_identity(handler, connect):
    if not wx.ENABLED:
        return 'local-operator'  # The local-only service still requires its operating password.
    with closing(connect()) as db:
        person = wx.profile(db, handler)
    if person is None:
        return None
    return person['uid'] if person['openid'] in ADMIN_OPENIDS else ''


def session(handler, identity):
    signature = digest(wx.cookie(handler, COOKIE))
    with _lock:
        owner, expires = _sessions.get(signature, (None, 0))
        return owner == identity and expires > time.monotonic()


def login(handler, data, identity):
    now = time.monotonic()
    with _lock:
        while _attempts and _attempts[0] <= now - 60:
            _attempts.popleft()
        if len(_attempts) >= 8:
            return handler.reply(429, 429, '尝试次数过多，请一分钟后重试', {})
        submitted = data.get('password')
        if not isinstance(submitted, str) or not secrets.compare_digest(digest(submitted), _password):
            _attempts.append(now)
            return handler.reply(401, 401, '运营密码不正确', {})
        _attempts.clear()
        _sessions.pop(digest(wx.cookie(handler, COOKIE)), None)
        for token in [token for token, (_, expiry) in _sessions.items() if expiry <= now]:
            del _sessions[token]
        token = secrets.token_urlsafe(32)
        _sessions[digest(token)] = (identity, now + SESSION_SECONDS)
    return handler.reply(200, 0, 'ok', {}, cookies=(cookie(token, SESSION_SECONDS),))


def same_origin(handler):
    origin = handler.headers.get('Origin')
    if wx.ENABLED:
        return origin == wx.ORIGIN
    port = handler.server.server_port
    return origin in (f'http://127.0.0.1:{port}', f'http://localhost:{port}')


def overview(db, now, activity):
    since = (now.date() - timedelta(days=6)).isoformat()
    days = dict(db.execute(f'''SELECT substr(created,1,10), COUNT(*) FROM records r
                              WHERE {lottery.FORMAL} AND created>=? GROUP BY substr(created,1,10)''', (since,)))
    trend = []
    for offset in range(6, -1, -1):
        date = (now.date() - timedelta(days=offset)).isoformat()
        trend.append(dict(date=date, count=days.get(date, 0)))
    return dict(users=db.execute('SELECT COUNT(*) FROM users').fetchone()[0],
                total=db.execute(f'SELECT COUNT(*) FROM records r WHERE {lottery.FORMAL}').fetchone()[0],
                today=trend[-1]['count'],
                pending=db.execute("SELECT COUNT(*) FROM shipping WHERE status='PENDING'").fetchone()[0],
                activity=activity, trend=trend, prizes=lottery.inventory(db))


def query_value(query, key, default=''):
    return query.get(key, [default])[0]


def search_value(query):
    return query_value(query, 'q').strip()[:100].lower()


def paged(db, base, fields, params, order, query, pack, export=False):
    if export:
        return (pack(row) for row in db.execute(f'SELECT {fields} {base} ORDER BY {order}', params))
    try:
        page = max(1, int(query_value(query, 'page', '1')[:8]))
    except ValueError:
        page = 1
    total = db.execute(f'SELECT COUNT(*) {base}', params).fetchone()[0]
    page = min(page, max(1, (total + PAGE_SIZE - 1) // PAGE_SIZE))
    rows = db.execute(f'SELECT {fields} {base} ORDER BY {order} LIMIT ? OFFSET ?',
                      (*params, PAGE_SIZE, (page - 1) * PAGE_SIZE))
    return dict(rows=[pack(row) for row in rows], total=total, page=page, page_size=PAGE_SIZE)


def users(db, query, export=False):
    base = 'FROM users u LEFT JOIN wx_people p ON p.uid=u.id'
    fields = f'''u.id, u.joined, u.last_draw, p.openid, p.nickname,
                 (SELECT COUNT(*) FROM records r WHERE r.user=u.id AND {lottery.FORMAL}) AS draws'''
    params = ()
    keyword = search_value(query)
    if keyword:
        base += " WHERE instr(lower(u.id||' '||COALESCE(p.openid,'')||' '||COALESCE(p.nickname,'')),?)>0"
        params = (keyword,)
    return paged(db, base, fields, params, 'u.joined DESC,u.id', query, dict, export)


def records(db, query, now, shipping=False, export=False):
    fields = lottery.RECORD_FIELDS + ', p.openid, p.nickname'
    base = f'{lottery.RECORD_SOURCE} LEFT JOIN wx_people p ON p.uid=r.user WHERE {lottery.FORMAL}'
    params = []
    if shipping:
        base += ' AND r.slot<>1'
        status = query_value(query, 'status', 'PENDING')
        if status in ('PENDING', 'SHIPPED'):
            base += ' AND s.status=?'
            params.append(status)
        elif status == 'ADDRESS_REQUIRED':
            base += ' AND s.status IS NULL'
    else:
        kind = query_value(query, 'kind')
        if kind == 'coupon':
            base += ' AND r.slot=1'
        elif kind == 'physical':
            base += ' AND r.slot<>1'
    keyword = search_value(query)
    if keyword:
        base += """ AND instr(lower(r.id||' '||COALESCE(p.openid,'')||' '||COALESCE(p.nickname,'')||' '||
                    CASE WHEN r.slot=1 THEN COALESCE(r.code,'DEMO-'||substr(r.id,1,8)) ELSE '' END||' '||
                    COALESCE(s.tracking,'')),?)>0"""
        params.append(keyword)

    def pack(row):
        item = lottery.record_item(row, now, include_address=shipping)
        return {**item, 'user_id': row['user'], 'openid': row['openid'], 'nickname': row['nickname']}

    return paged(db, base, fields, params, 'r.created DESC,r.id', query, pack, export)


def csv_cell(value):
    if value is None:
        return ''
    if isinstance(value, str) and value.lstrip()[:1] in ('=', '+', '-', '@'):
        return "'" + value
    return value


def export_file(rows, columns):
    stream = io.StringIO(newline='')
    writer = csv.writer(stream)
    writer.writerow([label for _, label in columns])
    writer.writerows([csv_cell(row[key]) for key, _ in columns] for row in rows)
    return stream.getvalue().encode('utf-8-sig')


USER_COLUMNS = (('id', '用户编号'), ('openid', '微信 OpenID'), ('nickname', '昵称'),
                ('joined', '首次参与时间'), ('last_draw', '最近抽奖日期'), ('draws', '累计抽奖'))
RECORD_COLUMNS = (('record_id', '抽奖编号'), ('user_id', '用户编号'), ('openid', '微信 OpenID'),
                  ('nickname', '昵称'), ('prize_name', '奖品'), ('created_at', '抽奖时间'),
                  ('state', '奖品状态'), ('shipping_status', '配送状态'))


def service(handler, path, data, connect, now, activity):
    route = (handler.command, path.removeprefix(PREFIX))
    identity = operator_identity(handler, connect)
    if not identity:
        return handler.reply(403, 403, '仅限活动管理员访问', {})
    if route == ('GET', 'session'):
        result = dict(configured=_password is not None, authenticated=session(handler, identity),
                      mode='wechat' if wx.ENABLED else 'demo')
        return handler.reply(200, 0, 'ok', result)
    if _password is None:
        return handler.reply(503, 503, '管理后台尚未配置运营密码', {})
    if handler.command == 'POST' and not same_origin(handler):
        return handler.reply(403, 403, '请求来源无效', {})
    if route == ('POST', 'login'):
        return login(handler, data, identity)
    if not session(handler, identity):
        return handler.reply(401, 401, '请登录管理后台', {})
    if route == ('POST', 'logout'):
        with _lock:
            _sessions.pop(digest(wx.cookie(handler, COOKIE)), None)
        return handler.reply(200, 0, 'ok', {}, cookies=(cookie('', 0),))

    query = parse_qs(urlsplit(handler.path).query)
    try:
        with closing(connect()) as db, db:
            if handler.command == 'POST':
                db.execute('BEGIN IMMEDIATE')
            if route == ('GET', 'overview'):
                result = overview(db, now, activity)
            elif route == ('GET', 'users'):
                result = users(db, query)
            elif route == ('GET', 'records'):
                result = records(db, query, now)
            elif route == ('GET', 'shipping'):
                result = records(db, query, now, shipping=True)
            elif route == ('GET', 'prizes'):
                result = lottery.inventory(db)
            elif route == ('POST', 'prizes'):
                result = lottery.configure_prize(db, data)
            elif route == ('POST', 'shipping'):
                lottery.ship(db, data, now)
                result = {}
            elif route == ('POST', 'redeem'):
                lottery.redeem(db, data, now)
                result = {}
            elif route == ('GET', 'users.csv'):
                body = export_file(users(db, query, export=True), USER_COLUMNS)
                return handler.csv_file('participants.csv', body)
            elif route == ('GET', 'records.csv'):
                body = export_file(records(db, query, now, export=True), RECORD_COLUMNS)
                return handler.csv_file('lottery-records.csv', body)
            else:
                return handler.reply(404, 404, '管理接口不存在', {})
        return handler.reply(200, 0, 'ok', result)
    except lottery.RuleError as err:
        return handler.reply(409, 409, str(err), {})
    except sqlite3.Error:
        return handler.reply(503, 503, '数据暂时不可用，请稍后重试', {})
