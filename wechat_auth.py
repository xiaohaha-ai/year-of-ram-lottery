"""WeChat service-account OAuth. Upstream tokens stay in the callback request."""
import hashlib
import json
import os
import re
import secrets
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.cookies import SimpleCookie, CookieError
from urllib.parse import urlencode, urlsplit
from urllib.request import urlopen

APP_ID = os.getenv('WECHAT_APP_ID', '')
SECRET = os.getenv('WECHAT_APP_SECRET', '')
ORIGIN = os.getenv('WECHAT_PUBLIC_ORIGIN', '').rstrip('/')
ENABLED = bool(APP_ID and SECRET and ORIGIN)
if any((APP_ID, SECRET, ORIGIN)) and (not ENABLED or not re.fullmatch(r'https://[a-zA-Z0-9.-]+(?::\d+)?', ORIGIN)):
    raise RuntimeError('请完整配置服务号和 HTTPS 授权域名')

class OAuthError(Exception):
    pass

def cookie(handler, name):
    try:
        item = SimpleCookie(handler.headers.get('Cookie','')).get(name)
        return item.value if item else ''
    except CookieError:
        return ''

def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def schema(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS wx_people(uid TEXT PRIMARY KEY, app TEXT NOT NULL, openid TEXT NOT NULL,
        nickname TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '', consent INTEGER NOT NULL DEFAULT 0, UNIQUE(app,openid));
    CREATE TABLE IF NOT EXISTS wx_sessions(token TEXT PRIMARY KEY, uid TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS wx_states(state TEXT PRIMARY KEY,binding TEXT NOT NULL, scope TEXT NOT NULL, uid TEXT,
        destination TEXT NOT NULL, expires INTEGER NOT NULL);''')

def profile(db, handler):
    return db.execute('SELECT p.* FROM wx_sessions s JOIN wx_people p ON p.uid=s.uid WHERE s.token=? AND s.expires>? AND p.app=?',
                      (digest(cookie(handler,'__Host-ram_session')),time.time(),APP_ID)).fetchone()

def redirect(handler, destination, cookies=()):
    handler.send_response(303)
    handler.send_header('Location',destination)
    handler.send_header('Cache-Control','no-store')
    handler.send_header('Referrer-Policy','no-referrer')
    for name,value,age in cookies:
        handler.send_header('Set-Cookie', f'{name}={value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={age}')
    handler.end_headers()

def start(handler, connect, query):
    dest=query.get('next',['/'])[0]
    if dest not in ('/', '/center', '/admin/'): dest='/'
    scope='snsapi_userinfo' if query.get('scope')==['profile'] else 'snsapi_base'
    state=secrets.token_urlsafe(24); binding=secrets.token_urlsafe(24)
    with closing(connect()) as db, db:
        person=profile(db,handler)
        db.execute('DELETE FROM wx_states WHERE expires<=?',(time.time(),))
        db.execute('DELETE FROM wx_sessions WHERE expires<=?',(time.time(),))
        db.execute('INSERT INTO wx_states VALUES(?,?,?,?,?,?)',(digest(state),digest(binding),scope,person['uid'] if person else None,dest,time.time()+600))
    params={'appid':APP_ID,'redirect_uri':ORIGIN+'/auth/wechat/callback','response_type':'code','scope':scope,'state':state}
    redirect(handler,'https://open.weixin.qq.com/connect/oauth2/authorize?'+urlencode(params)+'#wechat_redirect',[('__Host-ram_state',binding,600)])

def upstream(path, params):
    try:
        with urlopen('https://api.weixin.qq.com/'+path+'?'+urlencode(params),timeout=8) as stream:
            result=json.loads(stream.read(65536).decode('utf-8'))
    except (OSError,ValueError) as err:
        raise OAuthError('unavailable') from err
    if not isinstance(result,dict) or result.get('errcode',0): raise OAuthError('denied')
    return result

def callback(handler,connect,query):
    state=query.get('state',[''])[0]; binding=cookie(handler,'__Host-ram_state');dest='/'
    cleanup=[('__Host-ram_state','',0)]
    try:
        with closing(connect()) as db, db:
            db.execute('BEGIN IMMEDIATE')
            row=db.execute('SELECT * FROM wx_states WHERE state=? AND binding=? AND expires>?',(digest(state),digest(binding),time.time())).fetchone()
            if not row: raise OAuthError('expired')
            db.execute('DELETE FROM wx_states WHERE state=?',(digest(state),));dest=row['destination']
        code=query.get('code',[''])[0]
        if not code or code=='authdeny':raise OAuthError('denied')
        token=upstream('sns/oauth2/access_token',{'appid':APP_ID,'secret':SECRET,'code':code,'grant_type':'authorization_code'})
        if str(token.get('is_snapshotuser',0))=='1': raise OAuthError('snapshot')
        openid=token.get('openid');nick=avatar='';consent=row['scope']=='snsapi_userinfo'
        if not isinstance(openid,str) or not openid:raise OAuthError('denied')
        if consent:
            if 'snsapi_userinfo' not in token.get('scope','').split(',') or not token.get('access_token'):raise OAuthError('denied')
            info=upstream('sns/userinfo',{'access_token':token['access_token'],'openid':openid,'lang':'zh_CN'})
            if str(info.get('is_snapshotuser',0))=='1':raise OAuthError('snapshot')
            if info.get('openid')!=openid:raise OAuthError('denied')
            nick=str(info.get('nickname') or '')[:128]; avatar=str(info.get('headimgurl') or '')
            if avatar.startswith('http://'): avatar='https://'+avatar[7:]
            if urlsplit(avatar).scheme!='https':avatar=''
        with closing(connect()) as db, db:
            db.execute('BEGIN IMMEDIATE');p=db.execute('SELECT * FROM wx_people WHERE app=? AND openid=?',(APP_ID,openid)).fetchone()
            if row['uid'] and (not p or p['uid']!=row['uid']): raise OAuthError('mismatch')
            uid=p['uid'] if p else secrets.token_urlsafe(30)
            if not p:
                joined=datetime.now(timezone(timedelta(hours=8))).isoformat()
                db.execute('INSERT INTO users(id,joined) VALUES(?,?)',(uid,joined))
                db.execute('INSERT INTO wx_people(uid,app,openid) VALUES(?,?,?)',(uid,APP_ID,openid))
            if consent:db.execute('UPDATE wx_people SET nickname=?,avatar=?,consent=1 WHERE uid=?',(nick,avatar,uid))
            old=digest(cookie(handler,'__Host-ram_session'));db.execute('DELETE FROM wx_sessions WHERE token=?',(old,))
            sid=secrets.token_urlsafe(32);age=15*86400;db.execute('INSERT INTO wx_sessions VALUES(?,?,?)',(digest(sid),uid,time.time()+age))
        redirect(handler,dest,cleanup+[('__Host-ram_session',sid,age)])
    except OAuthError as err:
        redirect(handler,dest+'?wx_error='+str(err),cleanup)
