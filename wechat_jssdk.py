"""Sign activity pages with the service account's JS API ticket (single process)."""
import hashlib
import json
import logging
import secrets
import threading
import time
from http.client import HTTPException
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import wechat_auth as wx


class TicketError(Exception):
    def __init__(self, code=None):
        self.code = code


def fetch_credential(request, field):
    try:
        with urlopen(request, timeout=5) as response:
            result = json.loads(response.read(65536))
    except (OSError, ValueError, HTTPException):
        raise TicketError() from None
    if not isinstance(result, dict):
        raise TicketError()
    if result.get('errcode', 0) != 0:
        code = result.get('errcode')
        # Only the numeric provider error belongs in logs, never the upstream URL/body.
        logging.warning('WeChat JS-SDK %s error %s', field, code if type(code) is int else 'unknown')
        raise TicketError(code)
    value, ttl = result.get(field), result.get('expires_in')
    if not isinstance(value, str) or not value or type(ttl) is not int or ttl < 1:
        raise TicketError()
    return value, time.monotonic() + ttl - min(120, ttl // 10)


class TicketCache:
    def __init__(self):
        self.lock = threading.Lock()
        self.token = self.ticket = ('', 0)
        self.retry_after = 0

    def get(self):
        with self.lock:
            now = time.monotonic()
            if now < self.ticket[1]:
                return self.ticket[0]
            if now < self.retry_after:
                raise TicketError()
            try:
                for attempt in range(2):
                    if time.monotonic() >= self.token[1]:
                        body = json.dumps({'grant_type': 'client_credential', 'appid': wx.APP_ID,
                                           'secret': wx.SECRET, 'force_refresh': False}).encode()
                        request = Request('https://api.weixin.qq.com/cgi-bin/stable_token', body,
                                          headers={'Content-Type': 'application/json'})
                        self.token = fetch_credential(request, 'access_token')
                    query = urlencode({'access_token': self.token[0], 'type': 'jsapi'})
                    try:
                        self.ticket = fetch_credential('https://api.weixin.qq.com/cgi-bin/ticket/getticket?' + query, 'ticket')
                        return self.ticket[0]
                    except TicketError as err:
                        if attempt or err.code not in (40001, 40014, 42001):
                            raise
                        self.token = ('', 0)
            except TicketError:
                self.retry_after = time.monotonic() + 5
                raise


cache = TicketCache()


def signature(ticket, nonce, timestamp, url):
    text = f'jsapi_ticket={ticket}&noncestr={nonce}&timestamp={timestamp}&url={url}'
    return hashlib.sha1(text.encode('utf-8')).hexdigest()


def config(url):
    # Compare the page before the query; sign the original bytes including the query.
    if (not isinstance(url, str) or len(url) > 8192 or not url.isascii() or not url.isprintable()
            or any(char in url for char in ('#', ' ', '\\'))
            or url.partition('?')[0] not in (wx.ORIGIN + '/', wx.ORIGIN + '/center')):
        raise ValueError('签名地址须为当前活动页面')
    ticket = cache.get()
    nonce = secrets.token_urlsafe(18)
    timestamp = int(time.time())
    return dict(appId=wx.APP_ID, timestamp=timestamp, nonceStr=nonce,
                signature=signature(ticket, nonce, timestamp, url))
