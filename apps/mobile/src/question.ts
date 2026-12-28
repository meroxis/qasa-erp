/** A yes-or-no question put to the person (confirm() in confirm.tsx). `tone`: 'danger' for what can't be undone. */
export interface Question {
  title: string;
  text: string;
  yes: string;
  no: string;
  tone: 'plain' | 'danger';
}

/**
 * One question at a time, answered once. Whatever is not a clear yes is a no: a second question while one is open (a
 * second tap on the same button), a question nobody can show, and one whose box is taken away while it is open (the app
 * locked itself, the phone was unpaired).
 */
export class Asker {
  private open: { question: Question; resolve(yes: boolean): void } | null = null;
  private show: ((question: Question | null) => void) | null = null;

  ask(question: Question): Promise<boolean> {
    if (this.open || !this.show) return Promise.resolve(false);
    const show = this.show;
    return new Promise((resolve) => {
      this.open = { question, resolve };
      show(question);
    });
  }

  /** The answer to `question`; one that was answered already keeps its first answer. */
  answer(question: Question, yes: boolean): void {
    const open = this.open;
    if (!open || open.question !== question) return;
    this.open = null;
    this.show?.(null);
    open.resolve(yes);
  }

  /** The question that is open, if any, is answered no. */
  drop(): void {
    if (this.open) this.answer(this.open.question, false);
  }

  /** The box is on the screen (ConfirmHost); what this returns takes it away. */
  host(show: (question: Question | null) => void): () => void {
    // the box of another screen that is still there: its question goes with it
    this.drop();
    this.show = show;
    return () => {
      if (this.show !== show) return;
      this.drop();
      this.show = null;
    };
  }
}
