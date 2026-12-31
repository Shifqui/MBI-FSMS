import { beforeEach, describe, expect, it } from 'vitest';
import { chatLink, chatNumber, messageText, readOrder } from '@/domain/supplier-message';
import { at } from '@/domain/time';
import { enterDelivery } from '@/server/deliveries';
import { changeSetting } from '@/server/settings';
import { listFuels, saveFuel } from '@/server/station';
import { messageDetails, messageDraft, messageReminder, saveMessage, sentMessages, setMessageDetails, takeBackMessage } from '@/server/supplier-message';
import { close, delivery, newStation, readAll, refused, start, withoutShifts, type World } from './helpers';

describe('the text (B11)', () => {
  const facts = { dealerNo: '000000', name: 'Sample Filling Station', day: '2026-12-09', fuels: [{ code: 'LP92', sold: 1723.4, stock: 3319.6 }, { code: 'LAD', sold: 925, stock: -0.2 }] };

  it('has the layout that the area manager knows', () => {
    expect(messageText(facts, { litres: { LP92: 6600 }, bowser: 'LX-0000', deliveryDay: '2026-12-10' })).toBe(`Dealer Account No : [ 000000 ]
Customer Name : [ Sample Filling Station ]

DAILY SALES & STOCKS

2026.12.09
👉 SALES
LP92 = 1723
LAD = 925

2026.12.09
👉 STOCKS
LP92 = 3320
LAD = 0

ORDER FORM
Product & Quantity
* LP92 = 6600
* LAD =
* LP95 =
* LSD =

Own collection Bowser No : [ LX-0000 ]
Delivery Date : [ 10.12.2026 ]`);
  });

  it('leaves the bowser and the date empty when nothing is ordered', () => {
    expect(messageText(facts, { litres: {}, bowser: 'LX-0000', deliveryDay: '2026-12-10' })).toMatch(/\* LP92 =\n[^]*Bowser No : \[ {2}\]\nDelivery Date : \[ {2}\]$/);
  });

  it('reads the order', () => {
    const D = '2026-12-10', read = (x: Record<string, unknown>) => readOrder({ bowser: ' lx  1 ', deliveryDay: D, ...x }, D);
    expect(read({ 'order-LP92': '6,600', 'order-LAD': '', 'order-LSD': '0' })).toEqual({ order: { litres: { LP92: 6600 }, bowser: 'LX 1', deliveryDay: D }, errors: {} });
    expect(Object.keys(read({ 'order-LP92': '1.5', 'order-LAD': 'x', 'order-LSD': 100000 }).errors)).toEqual(['order-LP92', 'order-LAD', 'order-LSD']);
    expect(Object.keys(read({ 'order-LAD': 1, bowser: '', deliveryDay: '' }).errors)).toEqual(['bowser', 'deliveryDay']);
    expect(read({ 'order-LAD': 1, deliveryDay: '2026-12-09' }).errors.deliveryDay).toContain('over');
    // Without an order they don't matter
    expect(readOrder({}, D)).toEqual({ order: { litres: {}, bowser: '', deliveryDay: '' }, errors: {} });
  });

  it('makes a link that opens WhatsApp', () => {
    expect(['077 000 0000', '+94 77 000 0000', '0094770000000', '94770000000', '+44 20 0000 0000'].map(chatNumber)).toEqual(['94770000000', '94770000000', '94770000000', '94770000000', '442000000000']);
    expect(['770000000x', '12', '077 000 000', '+94 77 000 000', ''].map(chatNumber)).toEqual([null, null, null, null, null]);
    expect(chatLink('94770000000', 'A = 1\n[ & ] 👉')).toBe('https://wa.me/94770000000?text=A%20%3D%201%0A%5B%20%26%20%5D%20%F0%9F%91%89');
    expect(chatLink(null, 'A')).toBe('https://wa.me/?text=A');
  });
});

let w: World, sold = 0;
const D1 = '2026-12-01', D2 = '2026-12-02', D3 = '2026-12-03';
const details = (over: Record<string, unknown> = {}, who = w.manager) => w.as(who, (c) => setMessageDetails(c, { dealerNo: ' 000 000 ', dealerName: 'Sample Filling Station', phone: '077 000 0000', ...over }));
const draft = async () => (await w.as(w.manager, (c) => messageDraft(c)))!;
const save = async (over: Record<string, unknown> = {}) => { const { dayId } = await draft(); return w.as(w.manager, (c) => saveMessage(c, { dayId, ...over })); };
/** Closes a day on which this much petrol was sold */
const day = async (date: string, petrol: number) => { w.clock(date, '21:00'); sold += petrol; await readAll(w, 1000, 2000, 3000 + sold, 4000); await close(w); };
beforeEach(async () => { w = await newStation(); sold = 0; await start(w); await withoutShifts(w); });

describe('the message of a day (B12)', () => {
  it('needs a closed day and the dealer number', async () => {
    expect(await w.as(w.manager, (c) => messageDraft(c))).toBeNull();
    await day(D1, 100);
    expect(await draft()).toMatchObject({ day: D1, facts: null });
    expect((await refused(save())).message).toContain('dealer account number');
    expect(Object.keys((await refused(details({ dealerNo: ' ', phone: '12' }))).fields)).toEqual(['dealerNo', 'phone']);
    await details({ dealerName: '', phone: '' });
    expect(await messageDetails(w.db)).toEqual({ dealerNo: '000 000', dealerName: null, phone: null });
    // The name on the bills, when the supplier has no other one
    const [{ name }] = await w.db.query<{ name: string }>('select name from station');
    expect(await draft()).toMatchObject({ phone: null, facts: { dealerNo: '000 000', name, day: D1, fuels: [{ code: 'LP92', sold: 100, stock: 4900 }, { code: 'LAD', sold: 0, stock: 5000 }] } });
  });

  it('asks for fuel when it is low, and not again before it has come', async () => {
    await details();
    await day(D1, 3500);
    w.clock(D2, '07:00');
    const first = await draft(), of = (d: typeof first, code: string) => d.products.find((p) => p.code === code)!;
    expect(first.products.map((p) => [p.code, p.fuel, p.litres])).toEqual([['LP92', 'Petrol 92', 6600], ['LAD', 'Auto Diesel', null], ['LP95', null, null], ['LSD', null, null]]);
    expect(first).toMatchObject({ phone: '94770000000', bowser: '', sent: null, behind: null, unnamed: [] });
    expect(first.deliveryDay >= D2).toBe(true);

    expect(Object.keys((await refused(save({ 'order-LP92': 6600 }))).fields)).toEqual(['bowser', 'deliveryDay']);
    await refused(save({ 'order-XX': 5, bowser: 'LX-1', deliveryDay: D3 }));
    await refused(w.as(w.manager, (c) => saveMessage(c, { dayId: first.dayId + 1 })));
    expect(await save({ 'order-LP92': '6600', bowser: 'lx-1', deliveryDay: D3 })).toEqual({ day: D1 });
    const { sent } = await draft();
    expect(sent).toMatchObject({ day: D1, orders: { LP92: 6600 }, bowser: 'LX-1', deliveryDay: D3, by: 'Test Manager' });
    expect(sent!.text).toBe(messageText(first.facts!, { litres: { LP92: 6600 }, bowser: 'LX-1', deliveryDay: D3 }));

    // The next day it is still low, but the fuel is on its way
    await day(D2, 200);
    w.clock(D3, '07:00');
    const second = await draft();
    expect(second).toMatchObject({ day: D2, sent: null, bowser: 'LX-1' });
    expect(of(second, 'LP92')).toMatchObject({ litres: null });
    expect(of(second, 'LP92').note).toContain('has not come yet');
    await save();
    // It comes, and is confirmed
    w.clock(D3, '10:00');
    await w.as(w.manager, (c) => enterDelivery(c, { ...delivery({ arrivedAt: `${D3}T09:00` }), 'nozzle-1': 1000, 'nozzle-3': 3000 + sold }));
    await day(D3, 100);
    expect(of(await draft(), 'LP92')).toMatchObject({ litres: null, note: 'No need to order yet.' });
    expect((await w.as(w.manager, (c) => sentMessages(c))).map((m) => m.day)).toEqual([D2, D1]);
  });

  it('can be taken back and sent again, and stays on record', async () => {
    await details();
    await day(D1, 3500);
    await save({ 'order-LP92': 6600, bowser: 'LX-1', deliveryDay: D3 });
    const { sent } = await draft();
    // Made again for the same day, it starts from the order once more
    expect((await draft()).products[0].litres).toBe(6600);
    expect(await w.as(w.manager, (c) => takeBackMessage(c, sent!.id))).toMatchObject({ day: D1 });
    expect((await draft()).sent).toBeNull();
    expect((await refused(w.as(w.manager, (c) => takeBackMessage(c, sent!.id)))).message).toContain('already');
    await expect(w.db.query('delete from supplier_message')).rejects.toThrow();
    await save();
    expect((await draft()).sent).toMatchObject({ orders: {}, bowser: null, deliveryDay: null });
  });

  it('names the fuels the way the supplier does', async () => {
    await details();
    await day(D1, 10);
    const diesel = (await listFuels(w.db))[1], set = (f: typeof diesel, supplierCode: string) => w.as(w.manager, (c) => saveFuel(c, f.id, { ...f, supplierCode }));
    await set(diesel, '');
    expect(await draft()).toMatchObject({ unnamed: ['Auto Diesel'], facts: { fuels: [{ code: 'LP92' }] } });
    await refused(set(diesel, 'lp92'));
    await set(diesel, 'lsd');
    expect((await draft()).products.map((p) => [p.code, p.fuel])).toEqual([['LP92', 'Petrol 92'], ['LAD', null], ['LP95', null], ['LSD', 'Auto Diesel']]);
  });
});

describe('the reminder (B13)', () => {
  const reminder = () => messageReminder(w.db, w.now);
  it('runs from 9:00 on the next morning until the message has gone out', async () => {
    await day(D1, 10);
    expect(await reminder()).toBeNull();
    await details();
    expect(await reminder()).toEqual({ from: at(D2, '09:00'), day: D1, closed: true });
    await w.as(w.owner, (c) => changeSetting(c, 'message_reminder_time', null, '08:30'));
    expect((await reminder())!.from).toEqual(at(D2, '08:30'));
    w.clock(D2, '08:00');
    await save();
    expect(await reminder()).toBeNull();
    // On the day after, 2 December is still open
    w.clock(D3, '07:00');
    expect(await reminder()).toEqual({ from: at(D3, '08:30'), day: D2, closed: false });
    expect((await draft()).behind).toBe(D2);
  });
});

describe('who sends it', () => {
  it('keeps it from an operator', async () => {
    await details();
    await day(D1, 10);
    for (const run of [() => w.as(w.operator, (c) => messageDraft(c)), () => w.as(w.operator, (c) => saveMessage(c, {})), () => w.as(w.operator, (c) => sentMessages(c)), () => w.as(w.operator, (c) => takeBackMessage(c, 1)), () => details({}, w.operator)]) expect((await refused(run())).message).toBeTruthy();
    expect((await w.as(w.owner, (c) => messageDraft(c)))!.day).toBe(D1);
  });
});
