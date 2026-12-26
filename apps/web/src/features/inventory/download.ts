/** Save text as a file in the browser (used for the error report and the CSV template). */
export function downloadTextFile(filename: string, text: string, mime = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke after the click had a chance to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
