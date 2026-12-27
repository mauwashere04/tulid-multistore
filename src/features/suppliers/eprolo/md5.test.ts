import { describe, expect, it } from 'vitest';
import { md5, md5Bytes } from './md5';

describe('md5', () => {
  // RFC 1321, appendix A.5, plus the classic pangram pair. The 62- and 80-byte inputs cross the 56-byte padding
  // boundary and the 64-byte block boundary.
  it.each([
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['a', '0cc175b9c0f1b6a831c399e269772661'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
    ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd174ab98d277d9f5a5611c2c9f419d9f'],
    ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', '57edf4a22be3c955ac49da2e2107b67a'],
    ['The quick brown fox jumps over the lazy dog', '9e107d9d372bb6826bd81d3542a419d6'],
    ['The quick brown fox jumps over the lazy dog.', 'e4d909c290d0fb1ca068ffaddf22cbd0'],
  ])('md5(%j)', (input, expected) => {
    expect(md5(input)).toBe(expected);
  });

  it('hashes text as UTF-8 bytes', () => {
    const text = 'größe — ✓';
    expect(md5(text)).toBe(md5Bytes(new TextEncoder().encode(text)));
    expect(md5Bytes(new TextEncoder().encode('abc'))).toBe('900150983cd24fb0d6963f7d28e17f72');
  });
});
