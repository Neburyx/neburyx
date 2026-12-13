import { describe, expect, it } from 'vitest';
import { isProviderAddress } from './sign-in.js';

describe('the address of an identity provider', () => {
  it.each(['https://id.example.test', 'https://id.example.test/tenant/v2.0', 'https://id.example.test/authorize?p=policy', 'http://localhost:9400', 'http://127.0.0.1:9400', 'http://[::1]:9400'])('may be %s', (address) => {
    expect(isProviderAddress(address)).toBe(true);
  });

  it.each([
    'http://id.example.test',
    'http://127.0.0.1.example.test',
    'ftp://id.example.test',
    'https:id.example.test',
    'https:/id.example.test',
    'https:///id.example.test',
    ' https://id.example.test',
    'https://id.example.test ',
    'https://id.exa\nmple.test',
    'https:\\\\id.example.test',
    'https://id.example.test\\path',
    'https://@id.example.test',
    'https://:@id.example.test',
    'https://id.example.test/"quoted"',
    'https://id.example.test/{part}',
    'https://person@id.example.test',
    'https://:word@id.example.test',
    'https://id.example.test/#part',
    'not an address',
  ])('may not be %j', (address) => {
    expect(isProviderAddress(address)).toBe(false);
  });
});
