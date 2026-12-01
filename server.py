"""Same-origin lottery H5, WeChat authentication and operations console."""
import argparse
import getpass
import json
import os
import re
import secrets
import sqlite3
import tempfile
import uuid
import webbrowser
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

import admin
import lottery_data as lottery
import wechat_auth as wx
import wechat_jssdk

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / 'public'
TZ = timezone(timedelta(hours=8))

def now():
    return datetime.now(TZ)

def time_setting(name):
    value = os.environ.get(name)
    if not value:
        return None
    stamp = datetime.fromisoformat(value)
    return stamp if stamp.tzinfo else stamp.replace(tzinfo=TZ)

START = time_setting('H5_START')
END = time_setting('H5_END')

def phase():
    if START and now() < START:
        return 'UPCOMING'
    if END and now() >= END:
        return 'ENDED'
    return 'ACTIVE'

def connect():
    db = sqlite3.connect(DB_PATH, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    return db

def schema():
    with closing(connect()) as db, db:
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript('''CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, last_draw TEXT);
        CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,user TEXT, slot INTEGER, state TEXT, created TEXT,
          request TEXT, UNIQUE(user,request));''')
        wx.schema(db)
        lottery.schema(db, demo=not wx.ENABLED)

def award(db, user, slot, request):
    key = uuid.uuid4().hex
    code = f'RAM-{key[:16].upper()}' if wx.ENABLED and slot == 1 else None
    db.execute('INSERT INTO records(id,user,slot,state,created,request,code) VALUES(?,?,?,?,?,?,?)',
               (key,user,slot,'UNUSED' if slot == 1 else 'AWARDED',now().isoformat(),request,code))
    return key

class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(PUBLIC),**kwargs)

    def end_headers(self):
        self.send_header('X-Content-Type-Options','nosniff')
        path = urlsplit(self.path).path
        if path.startswith('/admin/') or path.startswith(admin.PREFIX):
            self.send_header('X-Frame-Options','DENY')
            self.send_header('Referrer-Policy','same-origin')
        if path.startswith('/admin/'):
            self.send_header('Cache-Control','no-store')
            self.send_header('Content-Security-Policy', "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
        if re.fullmatch(r'/assets/wheel/(rim|sectors|button)\.v\d+\.webp', path):
            self.send_header('Cache-Control','public, max-age=31536000, immutable')
        super().end_headers()

    def log_request(self, code='-', size='-'):
        # Callback URLs contain a one-time credential. Log the path only.
        self.log_message('%s %s %s', self.command,urlsplit(self.path).path,code)

    def send_head(self):
        # Check the resolved file for both GET and HEAD, including directory index requests.
        target = Path(self.translate_path(self.path)).resolve()
        if wx.ENABLED and target.is_relative_to(PUBLIC / 'admin'):
            identity = admin.operator_identity(self, connect)
            if not identity:
                path = urlsplit(self.path)
                if (self.command == 'GET' and path.path in ('/admin/', '/admin/index.html')
                        and identity is None
                        and 'wx_error' not in parse_qs(path.query)
                        and 'micromessenger' in self.headers.get('User-Agent', '').lower()):
                    wx.redirect(self, '/auth/wechat/start?next=/admin/')
                else:
                    self.send_error(403, 'Administrators only')
                return None
        return super().send_head()

    def do_GET(self):
        path=urlsplit(self.path).path
        if path in ('/auth/wechat/start','/auth/wechat/callback'):
            if not wx.ENABLED: return self.reply(503,503,'尚未配置微信网页授权',{})
            action = wx.start if path.endswith('start') else wx.callback
            return action(self,connect,parse_qs(urlsplit(self.path).query))
        if path.startswith(admin.PREFIX):
            return admin.service(self,path,{},connect,now(),phase())
        if path.startswith('/api/'):
            return self.service(path,{})
        if path.startswith('/address/'):
            self.send_response(302)
            self.send_header('Location','/center')
            self.end_headers()
            return
        if path in ('/','/center'):
            self.path='/index.html'
        if path == '/admin':
            self.send_response(308)
            self.send_header('Location', '/admin/' + ('?' + urlsplit(self.path).query if urlsplit(self.path).query else ''))
            self.end_headers()
            return
        super().do_GET()

    def do_POST(self):
        try:
            length=int(self.headers.get('Content-Length',0))
            if not 1 <= length <= 16000 or self.headers.get_content_type() != 'application/json':
                raise ValueError()
            payload=json.loads(self.rfile.read(length))
            if not isinstance(payload,dict): raise ValueError()
        except (ValueError, TypeError):
            return self.reply(400,1,'请求格式错误',{})
        path=urlsplit(self.path).path
        if path.startswith(admin.PREFIX):
            return admin.service(self,path,payload,connect,now(),phase())
        return self.service(path,payload)

    def reply(self,status,code,message,data,cookies=()):
        body=json.dumps(dict(code=code,message=message,data=data),ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        for cookie in cookies:
            self.send_header('Set-Cookie',cookie)
        if getattr(self,'new_cookie',None):
            self.send_header('Set-Cookie',f'h5_demo={self.new_cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=1296000')
        self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)

    def csv_file(self,name,body):
        self.send_response(200)
        self.send_header('Content-Type','text/csv; charset=utf-8')
        self.send_header('Content-Disposition',f'attachment; filename="{name}"')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def service(self,path,data):
        sid=wx.cookie(self,'h5_demo')
        route=(self.command,path)
        try:
            with closing(connect()) as db, db:
                person=wx.profile(db,self) if wx.ENABLED else None
                if wx.ENABLED:
                    if not person:
                        if (self.command,path)==('GET','/api/v1/activity/init'):
                            return self.reply(200,0,'ok',dict(mode='wechat',authenticated=False))
                        return self.reply(401,401,'请先在微信中授权登录',{})
                    sid=person['uid']
                if route == ('POST', '/api/v1/wechat/js-sdk-config'):
                    if not wx.ENABLED:
                        return self.reply(503, 503, '此环境未启用微信接口', {})
                    if self.headers.get('Origin') != wx.ORIGIN:
                        return self.reply(403, 403, '请求来源无效', {})
                    try:
                        settings = wechat_jssdk.config(data.get('url'))
                    except ValueError as err:
                        return self.reply(400, 400, str(err), {})
                    except wechat_jssdk.TicketError:
                        return self.reply(503, 503, '微信接口暂时不可用，请稍后重试', {})
                    return self.reply(200, 0, 'ok', settings)
                if self.command=='POST':
                    db.execute('BEGIN IMMEDIATE')
                user=db.execute('SELECT * FROM users WHERE id=?',(sid,)).fetchone()
                current=now()
                if not user:
                    if route!=('GET','/api/v1/activity/init') or wx.ENABLED:
                        return self.reply(401,401,'请刷新活动页面',{})
                    sid=self.new_cookie=secrets.token_urlsafe(30)
                    db.execute('INSERT INTO users(id,joined) VALUES(?,?)',(sid,current.isoformat()))
                    award(db,sid,1,'sample-coupon');award(db,sid,0,'sample-gift')
                today=current.date().isoformat()
                chances=int(not user or user['last_draw']!=today)
                if route==('GET','/api/v1/activity/init'):
                    result=dict(remain_chances=chances,activity_status=phase(),server_day=today,start_time=START.timestamp() if START else None,end_time=END.timestamp() if END else None,mode='wechat' if wx.ENABLED else 'demo',authenticated=bool(person),
                        profile={'nickname':person['nickname'],'avatar':person['avatar'],'authorized':bool(person['consent'])} if person else None)
                elif route==('GET','/api/v1/center/records'):
                    tab=parse_qs(urlsplit(self.path).query).get('tab',['prizes'])[0]
                    if tab not in ('prizes','history'):
                        return self.reply(404,404,'记录分类不存在',{})
                    rows=db.execute(f'{lottery.RECORDS} WHERE r.user=? ORDER BY r.created DESC',(sid,))
                    result={'records':[lottery.record_item(row,current,include_address=tab=='prizes') for row in rows]}
                elif route==('POST','/api/v1/center/shipping'):
                    row=lottery.submit_shipping(db,sid,data,current)
                    result=lottery.record_item(row,current,include_address=True)
                elif route==('POST','/api/v1/lottery/draw'):
                    if wx.ENABLED and not person['consent']: return self.reply(403,403,'请先授权微信头像和昵称',{})
                    req=str(data.get('request_id',''))
                    if not re.fullmatch(r'[\w-]{12,100}',req) or req.startswith('sample-'):
                        raise lottery.RuleError('请求标识无效')
                    r=db.execute(f'{lottery.RECORDS} WHERE r.user=? AND r.request=?',(sid,req)).fetchone()
                    if not r:
                        if phase() != 'ACTIVE':raise lottery.RuleError('当前活动未开放抽奖')
                        if not chances:raise lottery.RuleError('今日抽奖次数已用完，明天再来')
                        slot=lottery.reserve_prize(db,demo_first_draw=not wx.ENABLED and user['last_draw'] is None)
                        key=award(db,sid,slot,req)
                        db.execute('UPDATE users SET last_draw=? WHERE id=?',(today,sid))
                        r=db.execute(f'{lottery.RECORDS} WHERE r.id=?',(key,)).fetchone()
                    result={**lottery.record_item(r,current),'remain_chances':0}
                else:return self.reply(404,404,'接口不存在',{})
            return self.reply(200,0,'ok',result)
        except lottery.RuleError as err:return self.reply(409,409,str(err),{})
        except sqlite3.Error:return self.reply(503,503,'服务繁忙，请稍后重试',{})

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=8786)
    parser.add_argument('--listen', choices=('127.0.0.1', '0.0.0.0'), default='127.0.0.1')
    parser.add_argument('--open',action='store_true')
    parser.add_argument('--open-admin',action='store_true')
    parser.add_argument('--admin',action='store_true',help='Ask for an operations password when none is configured')
    parser.add_argument('--production', action='store_true', help='Require WeChat, an admin password and a persistent database')
    parser.add_argument('--db')
    args=parser.parse_args()
    if args.listen == '0.0.0.0' and not args.production:
        parser.error('公网监听需使用 --production')
    password=os.getenv('H5_ADMIN_PASSWORD','')
    if args.production and not (wx.ENABLED and password and args.db and Path(args.db).is_absolute()):
        parser.error('正式部署需要微信网页授权配置、运营密码与绝对数据库路径')
    if args.admin and not password:
        password=getpass.getpass('设置本次运行的运营密码（至少 12 个字符） ')
    if (args.admin or password) and not 12<=len(password)<=128:
        parser.error('运营密码长度需要在 12 到 128 个字符之间')
    admin.configure(password)
    DB_PATH=args.db or (str(ROOT/'wechat.sqlite3') if wx.ENABLED else str(Path(tempfile.gettempdir())/'year-of-ram-h5-preview.sqlite3'))
    os.umask(0o077)
    schema();server=ThreadingHTTPServer((args.listen,args.port),Handler)
    url=f'http://127.0.0.1:{server.server_port}/';print(url,flush=True)
    if args.open:webbrowser.open(url)
    if args.open_admin:webbrowser.open(url+'admin/')
    server.serve_forever()
