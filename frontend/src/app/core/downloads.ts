/** What `saveDownload` reads from an Angular `HttpResponse<Blob>`; kept structural so this file loads in Node checks. */
interface DownloadResponse {
  body: Blob | null;
  headers: { get(name: string): string | null };
}

/** Saves a workbook built in the browser under the given file name. */
export function saveWorkbook(data: ArrayBuffer, fileName: string) {
  const url = URL.createObjectURL(
    new Blob([data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves a file the API sent, under the name the server gave it (or `fallback`). */
export function saveDownload(response: DownloadResponse, fallback: string) {
  if (!response.body) throw new Error('The server returned an empty download.');
  const name =
    /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || fallback;
  const url = URL.createObjectURL(response.body),
    link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
