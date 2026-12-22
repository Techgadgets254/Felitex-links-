import { auth } from './firebase.ts';

let customerMemoryToken: string | null = null;

export function setCustomerMemoryToken(token: string | null) {
  customerMemoryToken = token;
}

export function getCustomerMemoryToken(): string | null {
  return customerMemoryToken;
}

async function getAuthHeader(): Promise<Record<string, string>> {
  if (customerMemoryToken) {
    return { Authorization: `Bearer ${customerMemoryToken}` };
  }
  const user = auth.currentUser;
  if (!user) return {};
  const idToken = await user.getIdToken();
  return { Authorization: `Bearer ${idToken}` };
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(await getAuthHeader()),
    ...(options.headers as Record<string, string> | undefined),
  };

  const res = await fetch(path, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // ignore json parse error
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export async function downloadAuthenticatedCsv(path: string, filename: string) {
  const headers = await getAuthHeader();
  const res = await fetch(path, { headers });
  if (!res.ok) {
    throw new Error(`Export failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
