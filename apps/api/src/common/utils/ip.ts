/**
 * IPv4/IPv6 address or CIDR, e.g. `192.168.1.0/24` or `172.18.0.0/16`.
 * Loose on purpose: Asterisk decides what it can actually match.
 */
export const IP_OR_CIDR_REGEX = /^[0-9a-fA-F:.]+(\/\d{1,3})?$/;
