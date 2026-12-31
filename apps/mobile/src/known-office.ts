import { LinkError, type Connection, type OfficeLink, type Requests } from './link';

/** How long a change waits for the office to say who the phone acts as, once connected. */
const WHO_TIMEOUT_MS = 20_000;

/**
 * The office as the screens and the outbox use it. One PC can keep several companies, and the link comes back by itself:
 * the company that answers now may not be the one a screen was opened for a moment ago. So a change (anything but
 * reading) goes only over a connection in which the office has said which company and which person this is
 * (/api/auth/me: known()), and over no other: a connection that dropped takes what was about to be sent with it. Reading
 * isn't held: what another company answered is thrown away with the screens as soon as it has said so (App.tsx).
 */
export class KnownOffice implements Requests {
  private at: Connection | null = null;
  private turn = 0;
  private readonly asking = new Set<(now: Connection | LinkError) => void>();

  constructor(private readonly link: Pick<OfficeLink, 'connect' | 'request'>, private readonly whoTimeoutMs = WHO_TIMEOUT_MS) {}

  /** The office said who the phone acts as over this connection: what waited for that goes. */
  known(at: Connection): void {
    this.at = at;
    for (const tell of [...this.asking]) tell(at);
  }

  /** The connection is gone (or it is asked again who the phone acts as). */
  lost(): void {
    this.at = null;
    for (const tell of [...this.asking]) tell(new LinkError('closed'));
  }

  /** It is another company or person than before: what was asked for the last one isn't sent any more. */
  another(): void {
    this.turn += 1;
  }

  /** Whether a change can go now. */
  get ready(): boolean {
    return !!this.at?.live;
  }

  /** The connection a change can go over now; 'closed' at once when there is none (what the outbox keeps waits there). */
  now(): Requests {
    if (!this.at?.live) throw new LinkError('closed');
    return this.at;
  }

  async request<T = unknown>(...[method, path, body, key]: Parameters<Requests['request']>) {
    if (method === 'GET') return this.link.request<T>(method, path, body, key);
    const turn = this.turn;
    const at = this.at?.live ? this.at : await this.connected();
    if (turn !== this.turn) throw new LinkError('closed');
    return at.request<T>(method, path, body, key);
  }

  /** Connected, and the office has said who the phone acts as. */
  private async connected(): Promise<Connection> {
    this.at = null;
    await this.link.connect();
    const now = this.at as Connection | null;
    if (now?.live) return now;
    return new Promise((resolve, reject) => {
      const done = (answer: Connection | LinkError) => {
        clearTimeout(timer);
        this.asking.delete(done);
        if (answer instanceof LinkError) reject(answer);
        else resolve(answer);
      };
      const timer = setTimeout(() => done(new LinkError('timeout')), this.whoTimeoutMs);
      this.asking.add(done);
    });
  }
}
