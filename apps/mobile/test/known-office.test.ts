import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { officeApi } from '../src/api';
import { KnownOffice } from '../src/known-office';
import { LinkError, OfficeLink } from '../src/link';
import { generateKeyPair } from '../src/protocol';
import { fakeOffice, waitFor } from './fake-office';

// 1.3: one PC can keep several companies, and may have opened another one by the time the link is back. A change goes
// only over a connection in which the office has said whose it is.
const linkTo = (o: ReturnType<typeof fakeOffice>) => new OfficeLink({ office: o.office, phone: generateKeyPair(), name: 'Raz phone', socket: o.socket, reconnect: false });
const changes = (o: ReturnType<typeof fakeOffice>) => o.seen.filter((m) => m.m !== 'hello' && m.m !== 'GET').map((m) => m.p);
const why = (work: Promise<unknown>) => work.then(() => 'made', (e: unknown) => (e as LinkError).code);

describe('a connection', () => {
  it('sends nothing once it has dropped, although the link is connected again', async () => {
    const o = fakeOffice();
    const link = linkTo(o);
    expect(link.here().live).toBe(false);
    await link.connect();
    const first = link.here();
    expect([first.live, first.by]).toEqual([true, { deviceId: 'device-7', company: 'Meroxis' }]);
    await first.request('POST', '/api/one', {});
    o.drop();
    await waitFor(() => link.state === 'offline');
    o.state.up = true;
    await link.connect();
    expect([first.live, link.here().live]).toEqual([false, true]);
    expect(await why(first.request('POST', '/api/two', {}))).toBe('closed');
    await link.here().request('POST', '/api/three', {});
    expect(changes(o)).toEqual(['/api/one', '/api/three']);
    link.close();
  });
});

describe('a change', () => {
  it('waits until the office has said who the phone acts as; reading doesn\'t', async () => {
    const o = fakeOffice();
    const link = linkTo(o);
    const there = new KnownOffice(link);
    const change = there.request('POST', '/api/rate', {});
    await there.request('GET', '/api/items');
    expect([changes(o), there.ready]).toEqual([[], false]);
    expect(() => there.now()).toThrow('closed');
    there.known(link.here());
    await change;
    expect([changes(o), there.ready]).toEqual([['/api/rate'], true]);
    await there.now().request('POST', '/api/next', {});
    expect(changes(o)).toEqual(['/api/rate', '/api/next']);
    link.close();
  });

  it('asked of one company isn\'t sent to the next one the PC has open', async () => {
    const o = fakeOffice();
    const link = linkTo(o);
    const there = new KnownOffice(link);
    await link.connect();
    there.known(link.here());
    o.drop();
    await waitFor(() => link.state === 'offline');
    o.state.up = true;
    // (nothing said that it has dropped yet: it isn't sent over a dead connection, nor over the new one)
    expect(there.ready).toBe(false);
    const change = why(there.request('POST', '/api/rate', {}));
    await waitFor(() => link.state === 'online');
    there.another();
    there.known(link.here());
    expect(await change).toBe('closed');
    expect(changes(o)).toEqual([]);
    await there.request('POST', '/api/theirs', {});
    expect(changes(o)).toEqual(['/api/theirs']);
    link.close();
  });

  it('is given up when the connection goes, when nobody says who it is, and when there is no office', async () => {
    const o = fakeOffice();
    const link = linkTo(o);
    const there = new KnownOffice(link);
    const change = why(there.request('POST', '/api/rate', {}));
    await waitFor(() => link.state === 'online');
    await new Promise((done) => setTimeout(done, 0));
    there.lost();
    expect(await change).toBe('closed');
    expect(await why(new KnownOffice(link, 30).request('POST', '/api/rate', {}))).toBe('timeout');
    o.drop();
    await waitFor(() => link.state === 'offline');
    expect(await why(there.request('POST', '/api/rate', {}))).toBe('unreachable');
    expect(changes(o)).toEqual([]);
    link.close();
  });

  it('goes that way from every screen and from the waiting list', async () => {
    const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8');
    expect(app).toContain('useMemo(() => (there ? officeApi(there) : null), [there])');
    expect(app).not.toMatch(/officeApi\(link\)/);
    // whose what waits is, is set before the first change can go over the connection
    expect(app.indexOf('gotMe(m, at.by);')).toBeLessThan(app.indexOf('there.known(at);'));
    // a method the API uses without GET is a change: the stock count's own one too
    const asked: string[] = [];
    const api = officeApi(new KnownOffice({ connect: async () => { throw new LinkError('unreachable'); }, request: async (m) => { asked.push(m); return { s: 200, b: {} as never }; } }));
    await api.brief();
    for (const change of [api.sendCount({}), api.draftSale({}), api.countInto('c-1', {})]) expect(await why(change)).toBe('unreachable');
    expect(asked).toEqual(['GET']);
  });
});
