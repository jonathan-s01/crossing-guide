// Who may use the app. Same idea and same ALLOWED_NETWORKS setting as Quick Tool Box and Bus times:
// without a setting, private home network ranges and Tailscale are allowed, and nothing from the internet.
import net from 'node:net';

export const DEFAULT_ALLOWED =
  '127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7,fe80::/10,100.64.0.0/10,fd7a:115c:a1e0::/48';

export function makeAccessCheck(list) {
  const blocks = new net.BlockList();
  const source = (list && list.trim()) || DEFAULT_ALLOWED;
  for (const raw of source.split(',').map((s) => s.trim()).filter(Boolean)) {
    const [addr, bits] = raw.split('/');
    if (!net.isIP(addr)) {
      console.warn(`ALLOWED_NETWORKS: ignoring ${raw}`);
      continue;
    }
    const type = net.isIPv6(addr) ? 'ipv6' : 'ipv4';
    if (bits == null) blocks.addAddress(addr, type);
    else blocks.addSubnet(addr, Number(bits), type);
  }
  return function addressAllowed(remote) {
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(remote || '');
    const a = m ? m[1] : remote || '';
    if (!net.isIP(a)) return false;
    return blocks.check(a, net.isIPv6(a) ? 'ipv6' : 'ipv4');
  };
}
