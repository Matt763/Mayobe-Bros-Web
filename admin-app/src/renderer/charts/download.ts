// Gives the person a file made on this computer (a CSV of a table): a blob link opened by a click, never sent
// anywhere. The sandboxed window has no file access of its own; the system's save dialog does the rest. Nothing
// happens without a document (server rendering in the tests).
export function downloadText(name: string, text: string, type = 'text/plain;charset=utf-8'): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
