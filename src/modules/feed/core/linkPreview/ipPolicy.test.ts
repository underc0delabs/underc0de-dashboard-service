import test from "node:test";
import assert from "node:assert/strict";
import { isPublicIp, parseIpv6 } from "./ipPolicy.js";

test("IPv4 privadas, reservadas y especiales se rechazan", () => {
  for (const ip of [
    "0.0.0.0",
    "0.1.2.3",
    "10.0.0.1",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "127.255.255.254",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.1.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.7",
    "203.0.113.9",
    "224.0.0.1",
    "239.255.255.250",
    "240.0.0.1",
    "255.255.255.255",
  ]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
});

test("IPv4 públicas se aceptan (incluidos bordes de los rangos)", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.0", "172.15.255.255", "172.32.0.0", "198.17.255.255", "198.20.0.0", "223.255.255.255", "104.16.0.1"]) {
    assert.equal(isPublicIp(ip), true, ip);
  }
});

test("IPv6: loopback, ULA, link-local, multicast, mapeadas y túneles se rechazan", () => {
  for (const ip of [
    "::",
    "::1",
    "0:0:0:0:0:0:0:1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:169.254.169.254",
    "::ffff:8.8.8.8",
    "::127.0.0.1",
    "64:ff9b::a9fe:a9fe",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "febf::1",
    "fec0::1",
    "ff02::1",
    "2001:db8::1",
    "2001::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "2002:7f00:1::1",
    "100::1",
  ]) {
    assert.equal(isPublicIp(ip), false, ip);
  }
});

test("IPv6 global se acepta", () => {
  for (const ip of ["2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "2800:3f0:4002:80a::2004"]) {
    assert.equal(isPublicIp(ip), true, ip);
  }
});

test("lo que no es una IP literal no pasa", () => {
  for (const v of ["localhost", "example.com", "", "1.2.3", "1.2.3.4.5", "999.1.1.1", "0x7f.1", "::gggg", "1.2.3.4 "]) {
    assert.equal(isPublicIp(v), false, v);
  }
});

test("parseIpv6 expande :: y la cola IPv4", () => {
  assert.deepEqual(parseIpv6("::ffff:1.2.3.4"), [0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
  assert.deepEqual(parseIpv6("2001:db8::1"), [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
  assert.equal(parseIpv6("1.2.3.4"), null);
});
