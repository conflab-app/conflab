export class ConflabError extends Error {
  constructor(code, message, detail) {
    super(message ?? code);
    this.name = 'ConflabError';
    this.code = code;
    this.detail = detail;
  }
}
