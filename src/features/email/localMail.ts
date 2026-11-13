/**
 * Local stand-in for the owner "new order" email. Nothing is sent.
 * The outbox records a message here when capture is on and no email provider is configured.
 */

export interface CapturedOwnerMail {
  at: string;
  to: string;
  subject: string;
  text: string;
}

const captured: CapturedOwnerMail[] = [];
let enabled = false;

export function setLocalMailCapture(on: boolean): void {
  enabled = on;
}

export function localMailCaptureOn(): boolean {
  return enabled;
}

export function captureOwnerMail(message: { to: string; subject: string; text: string }): void {
  captured.push({ at: new Date().toISOString(), to: message.to, subject: message.subject, text: message.text });
  if (captured.length > 50) captured.shift();
}

export function capturedOwnerMail(): readonly CapturedOwnerMail[] {
  return captured;
}
