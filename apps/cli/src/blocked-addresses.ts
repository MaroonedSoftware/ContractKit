import { BlockList, isIP } from 'node:net';

/**
 * Everything that is not a public unicast address, from the IANA special-purpose registries. The
 * list checks an IPv4-mapped IPv6 address (`::ffff:10.0.0.1`) against the IPv4 entries.
 */
const BLOCKED = new BlockList();
for (const [net, prefix] of [
    ['0.0.0.0', 8], // "this host"
    ['10.0.0.0', 8], // private
    ['100.64.0.0', 10], // carrier-grade NAT, also used for cloud-internal services
    ['127.0.0.0', 8], // loopback
    ['169.254.0.0', 16], // link-local, incl. cloud metadata
    ['172.16.0.0', 12], // private
    ['192.0.0.0', 24], // protocol assignments
    ['192.168.0.0', 16], // private
    ['198.18.0.0', 15], // benchmarking
    ['224.0.0.0', 4], // multicast
    ['240.0.0.0', 4], // reserved, incl. broadcast
] as const) {
    BLOCKED.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
    ['::', 96], // unspecified, loopback, and the deprecated IPv4-compatible form
    ['64:ff9b:1::', 48], // local-use NAT64
    ['2002::', 16], // 6to4, which embeds an IPv4 address
    ['fc00::', 7], // unique-local
    ['fe80::', 10], // link-local
    ['fec0::', 10], // deprecated site-local
    ['ff00::', 8], // multicast
] as const) {
    BLOCKED.addSubnet(net, prefix, 'ipv6');
}

/** The NAT64 prefix. An IPv6-only network resolves public IPv4 hosts to it, so the embedded address decides. */
const NAT64_PREFIX = /^64:ff9b::(?:([0-9a-f]{1,4}):)?([0-9a-f]{1,4})$/;

/**
 * Returns true when `ip` is an address plugin-extension fetches must never reach (SSRF guard):
 * loopback, private, link-local, or otherwise not public. Accepts IPv4 dotted-quad and IPv6 literals
 * in any spelling, with or without brackets. Text that is not an IP address, a hostname, is not
 * blocked here; the caller resolves those.
 */
export function isBlockedAddress(ip: string): boolean {
    // Strip brackets and the zone id (e.g. fe80::1%eth0).
    const host = ip
        .trim()
        .toLowerCase()
        .replace(/^\[(.*)\]$/, '$1')
        .replace(/%.*$/, '');
    const family = isIP(host);
    if (family === 4) return BLOCKED.check(host, 'ipv4');
    // No hostname holds a colon, so this is a malformed address rather than a name.
    if (family === 0) return host.includes(':');

    // One spelling per address: `64:ff9b::10.0.0.1` and `64:ff9b:0::a00:1` become `64:ff9b::a00:1`.
    const canonical = new URL(`http://[${host}]`).hostname.slice(1, -1);
    const nat64 = NAT64_PREFIX.exec(canonical);
    if (nat64) {
        const [high, low] = [parseInt(nat64[1] ?? '0', 16), parseInt(nat64[2]!, 16)];
        return BLOCKED.check([high >> 8, high & 0xff, low >> 8, low & 0xff].join('.'), 'ipv4');
    }
    return BLOCKED.check(canonical, 'ipv6');
}
