/** Something the person can act on: its message is printed without a stack trace. The rest is for --json. */
export class Failure extends Error {
  constructor(message, { exit = 1, ...details } = {}) {
    super(message);
    this.exit = exit;
    this.details = details;
  }
}

/** A mistake in the command itself. */
export const mistake = (message, details) => new Failure(message, { exit: 2, code: 'invalid_input', ...details });
