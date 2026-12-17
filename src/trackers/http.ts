import { FactoryError, messageOf } from '../util/errors.js';

export interface JsonRequest {
  method?: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
}

/** JSON over fetch with a timeout. Error messages carry the status and never the credentials. */
export async function requestJson(fetcher: typeof fetch, service: string, request: JsonRequest): Promise<unknown> {
  const where = `${request.method ?? 'GET'} ${new URL(request.url).pathname}`;
  let response: Response;
  try {
    response = await fetcher(request.url, {
      method: request.method ?? 'GET',
      headers: { Accept: 'application/json', ...request.headers, ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new FactoryError(`${service} could not be reached (${where}): ${messageOf(error)}`);
  }
  const text = await response.text();
  if (!response.ok) throw new FactoryError(`${service} answered ${response.status} to ${where}: ${text.slice(0, 300)}`);
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new FactoryError(`${service} sent an unreadable answer to ${where}.`);
  }
}
