"""Inventory, draw records and fulfillment shared by the H5 and its admin."""
import re
import secrets
from datetime import timedelta

PRIZES = ('新春礼盒', '新春礼券', '青瓷茶具', '羊年杯', '羊年摆件', '香薰蜡烛')
FORMAL = "r.request NOT IN ('sample-coupon', 'sample-gift')"
RECORD_FIELDS = 'r.*, s.status AS shipping_status, s.name, s.phone, s.address, s.carrier, s.tracking'
RECORD_SOURCE = 'FROM records r LEFT JOIN shipping s ON s.record_id=r.id'
RECORDS = f'SELECT {RECORD_FIELDS} {RECORD_SOURCE}'


class RuleError(Exception):
    pass


def schema(db, demo):
    with db:
        db.execute('BEGIN IMMEDIATE')
        if 'joined' not in {row['name'] for row in db.execute('PRAGMA table_info(users)')}:
            db.execute('ALTER TABLE users ADD COLUMN joined TEXT')
        if 'code' not in {row['name'] for row in db.execute('PRAGMA table_info(records)')}:
            db.execute('ALTER TABLE records ADD COLUMN code TEXT')
        db.execute('''CREATE TABLE IF NOT EXISTS prize_config (
            slot INTEGER PRIMARY KEY, stock INTEGER NOT NULL CHECK(stock >= 0),
            weight INTEGER NOT NULL CHECK(weight >= 0), enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
            issued INTEGER NOT NULL CHECK(issued >= 0))''')
        if 'issued' not in {row['name'] for row in db.execute('PRAGMA table_info(prize_config)')}:
            db.execute('ALTER TABLE prize_config ADD COLUMN issued INTEGER NOT NULL DEFAULT 0')
            db.execute(f'''UPDATE prize_config SET issued=(SELECT COUNT(*) FROM records r
                           WHERE r.slot=prize_config.slot AND {FORMAL})''')
        db.execute('''CREATE TABLE IF NOT EXISTS shipping (
            record_id TEXT PRIMARY KEY REFERENCES records(id), name TEXT NOT NULL,
            phone TEXT NOT NULL, address TEXT NOT NULL, status TEXT NOT NULL,
            updated TEXT NOT NULL, carrier TEXT, tracking TEXT)''')
        db.execute('CREATE INDEX IF NOT EXISTS activity_records_by_prize ON records(slot, request)')
        db.execute('CREATE INDEX IF NOT EXISTS activity_records_by_date ON records(created DESC)')
        db.executemany(f'''INSERT OR IGNORE INTO prize_config(slot,stock,weight,enabled,issued)
                           SELECT ?, ?, 1, 1, COUNT(*) FROM records r WHERE r.slot=? AND {FORMAL}''',
                       [(slot, 100 if demo else 0, slot) for slot in range(len(PRIZES))])


def inventory(db):
    rows = db.execute('SELECT * FROM prize_config ORDER BY slot')
    return [dict(slot=row['slot'], name=PRIZES[row['slot']], stock=row['stock'],
                 issued=row['issued'], available=max(0, row['stock'] - row['issued']),
                 weight=row['weight'], enabled=bool(row['enabled'])) for row in rows]


def configure_prize(db, data):
    slot, stock, weight, enabled = (data.get(key) for key in ('slot', 'stock', 'weight', 'enabled'))
    if (type(slot) is not int or not 0 <= slot < len(PRIZES) or
            type(stock) is not int or not 0 <= stock <= 1_000_000 or
            type(weight) is not int or not 0 <= weight <= 10_000 or type(enabled) is not bool):
        raise RuleError('请核对库存、权重和启用状态')
    current = inventory(db)[slot]
    if stock < current['issued']:
        raise RuleError(f'总库存至少为已抽出的 {current["issued"]} 份')
    db.execute('UPDATE prize_config SET stock=?, weight=?, enabled=? WHERE slot=?',
               (stock, weight, int(enabled), slot))
    return inventory(db)[slot]


def reserve_prize(db, demo_first_draw=False):
    available = [p for p in inventory(db) if p['enabled'] and p['weight'] and p['available']]
    if not available:
        raise RuleError('当前奖品已抽完或尚未开放')
    prize = available[0]
    if not (demo_first_draw and prize['slot'] == 0):
        pick = secrets.randbelow(sum(item['weight'] for item in available))
        for prize in available:
            pick -= prize['weight']
            if pick < 0:
                break
    db.execute('UPDATE prize_config SET issued=issued+1 WHERE slot=?', (prize['slot'],))
    return prize['slot']


def record_item(row, now, include_address=False):
    coupon = row['slot'] == 1
    sample = row['request'] in ('sample-coupon', 'sample-gift')
    state = row['state'] if coupon else 'AWARDED'
    if state == 'UNUSED' and row['created'] < (now - timedelta(days=7)).isoformat():
        state = 'EXPIRED'
    shipping = None if coupon or sample else (row['shipping_status'] or 'ADDRESS_REQUIRED')
    code = (row['code'] or 'DEMO-' + row['id'][:8].upper()) if coupon else None
    item = dict(record_id=row['id'], slot=row['slot'], prize_name=PRIZES[row['slot']],
                state=state, created_at=row['created'], coupon_code=code, shipping_status=shipping,
                carrier=row['carrier'], tracking=row['tracking'])
    if include_address and row['shipping_status']:
        item.update(name=row['name'], phone=row['phone'], address=row['address'])
    return item


def record_id(data):
    value = data.get('record_id')
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-f]{32}', value):
        raise RuleError('记录编号无效')
    return value


def text_field(data, field, label, minimum, maximum):
    value = data.get(field)
    if not isinstance(value, str):
        raise RuleError(f'请填写{label}')
    value = value.strip()
    if field == 'address':
        value = ' '.join(value.splitlines())
    if not minimum <= len(value) <= maximum or any(not c.isprintable() for c in value):
        raise RuleError(f'请核对{label}的内容和长度')
    return value


def submit_shipping(db, user, data, now):
    key = record_id(data)
    row = db.execute(f'{RECORDS} WHERE r.id=? AND r.user=? AND r.slot<>1 AND {FORMAL}',
                     (key, user)).fetchone()
    if not row:
        raise RuleError('未找到可填写收货信息的奖品')
    if row['shipping_status'] == 'SHIPPED':
        raise RuleError('奖品已发货')
    name = text_field(data, 'name', '收货姓名', 1, 40)
    phone = text_field(data, 'phone', '手机号', 7, 24)
    if not re.fullmatch(r'\+?[0-9 ()-]+', phone) or not 7 <= sum(c.isdigit() for c in phone) <= 15:
        raise RuleError('请核对手机号')
    address = text_field(data, 'address', '详细地址', 6, 240)
    db.execute('''INSERT INTO shipping(record_id,name,phone,address,status,updated)
                  VALUES (?,?,?,?,'PENDING',?) ON CONFLICT(record_id) DO UPDATE SET
                  name=excluded.name, phone=excluded.phone, address=excluded.address, updated=excluded.updated''',
               (key, name, phone, address, now.isoformat()))
    return db.execute(f'{RECORDS} WHERE r.id=?', (key,)).fetchone()


def ship(db, data, now):
    key = record_id(data)
    carrier = text_field(data, 'carrier', '快递公司', 1, 40)
    tracking = text_field(data, 'tracking', '快递单号', 1, 60)
    changes = db.execute("""UPDATE shipping SET status='SHIPPED', carrier=?, tracking=?, updated=?
                          WHERE record_id=? AND status='PENDING'""", (carrier, tracking, now.isoformat(), key))
    if not changes.rowcount:
        raise RuleError('这条记录当前无法发货，请刷新')


def redeem(db, data, now):
    key = record_id(data)
    changes = db.execute(f"""UPDATE records AS r SET state='USED' WHERE id=? AND slot=1
                          AND state='UNUSED' AND created>=? AND {FORMAL}""",
                         (key, (now - timedelta(days=7)).isoformat()))
    if not changes.rowcount:
        raise RuleError('这张券当前无法核销，请刷新')
