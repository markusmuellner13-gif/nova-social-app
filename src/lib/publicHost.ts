import { lookup } from 'node:dns/promises';

/** False for any host that could be inside our own network (SSRF). */
export async function resolvesToPublicAddress(hostname: string): Promise<boolean> {
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(hostname)) return false;
  let addrs: { address: string; family: number }[];
  try {
    addrs = await lookup(hostname, { all: true });
  } catch {
    return false;
  }
  if (addrs.length === 0) return false;
  return addrs.every(({ address, family }) => {
    if (family === 6) {
      const a = address.toLowerCase();
      return !(a === '::1' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe80'));
    }
    const [p, q] = address.split('.').map(Number);
    if (p === 10 || p === 127 || p === 0) return false;
    if (p === 172 && q >= 16 && q <= 31) return false;
    if (p === 192 && q === 168) return false;
    if (p === 169 && q === 254) return false;
    return true;
  });
}
