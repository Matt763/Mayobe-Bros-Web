import { describe, it, expect } from 'vitest';
import { checkPassword, POLICY, passwordStrength, PASSWORD_MAX } from '../src/renderer/lib/passwordPolicy';

const rule = (pw: string, id: string) => checkPassword(pw).rules.find((r) => r.id === id)!;
const rep = (c: string, n: number) => c.repeat(n);

describe('password policy: the five rules and their labels', () => {
  it('lists the rules in the order of the checklist, in plain English', () => {
    const r = checkPassword('');
    expect(r.rules.map((x) => x.id)).toEqual(['upper', 'lower', 'digit', 'symbol', 'length']);
    expect(r.rules.map((x) => x.label)).toEqual(['2 uppercase letters', '2 lowercase letters', '3 numbers', '1 symbol', '10 characters']);
    expect(r.rules.map((x) => x.need)).toEqual([2, 2, 3, 1, 10]);
    expect(POLICY).toEqual({ upper: 2, lower: 2, digit: 3, symbol: 1, min: 10, max: 128 });
    expect(PASSWORD_MAX).toBe(128);
  });
  it('an empty password meets nothing', () => {
    const r = checkPassword('');
    expect(r.allMet).toBe(false);
    expect(r.rules.every((x) => !x.met && x.have === 0)).toBe(true);
    expect(passwordStrength('')).toBe(0);
  });
});

describe('boundaries, one rule at a time', () => {
  it('uppercase: 0, 1 and 2 letters (A to Z only)', () => {
    expect(rule('abc', 'upper')).toMatchObject({ have: 0, met: false });
    expect(rule('Abc', 'upper')).toMatchObject({ have: 1, met: false });
    expect(rule('ABc', 'upper')).toMatchObject({ have: 2, met: true });
    expect(rule('AbCdEf', 'upper')).toMatchObject({ have: 3, met: true });
  });
  it('lowercase: 1 and 2 letters', () => {
    expect(rule('AAa', 'lower')).toMatchObject({ have: 1, met: false });
    expect(rule('AAab', 'lower')).toMatchObject({ have: 2, met: true });
  });
  it('digits: 2 and 3', () => {
    expect(rule('aa12', 'digit')).toMatchObject({ have: 2, met: false });
    expect(rule('aa123', 'digit')).toMatchObject({ have: 3, met: true });
  });
  it('symbol: none, one, and space counts', () => {
    expect(rule('aA1', 'symbol')).toMatchObject({ have: 0, met: false });
    expect(rule('aA1!', 'symbol')).toMatchObject({ have: 1, met: true });
    expect(rule('a b', 'symbol')).toMatchObject({ have: 1, met: true });
    expect(rule('a_b', 'symbol')).toMatchObject({ have: 1, met: true });
  });
  it('length: 9 fails, 10 passes, 128 passes, 129 fails', () => {
    expect(rule(rep('a', 9), 'length')).toMatchObject({ have: 9, met: false });
    expect(rule(rep('a', 10), 'length')).toMatchObject({ have: 10, met: true });
    expect(rule(rep('a', 128), 'length')).toMatchObject({ have: 128, met: true });
    expect(rule(rep('a', 129), 'length')).toMatchObject({ have: 129, met: false });
    expect(checkPassword(rep('a', 129)).tooLong).toBe(true);
    expect(checkPassword(rep('a', 128)).tooLong).toBe(false);
  });
});

describe('what is a letter, a number, a symbol (spec decision 6)', () => {
  it('other-alphabet letters and accents are symbols, not letters', () => {
    const r = checkPassword('éÉñÑ');
    expect(r.rules.find((x) => x.id === 'upper')!.have).toBe(0);
    expect(r.rules.find((x) => x.id === 'lower')!.have).toBe(0);
    expect(r.rules.find((x) => x.id === 'symbol')!.have).toBe(4);
  });
  it('non-ASCII digits are symbols, not numbers', () => {
    expect(rule('٣٣٣', 'digit').have).toBe(0);
    expect(rule('٣٣٣', 'symbol').have).toBe(3);
  });
  it('an emoji is one character and one symbol', () => {
    const r = checkPassword('😀');
    expect(r.rules.find((x) => x.id === 'length')!.have).toBe(1);
    expect(r.rules.find((x) => x.id === 'symbol')!.have).toBe(1);
  });
  it('whitespace only: symbols and length, nothing else', () => {
    const r = checkPassword(rep(' ', 12));
    expect(r.rules.map((x) => x.met)).toEqual([false, false, false, true, true]);
    expect(r.allMet).toBe(false);
  });
  it('control characters are neither symbols nor allowed', () => {
    expect(rule('a\nb', 'symbol').have).toBe(0);
    expect(checkPassword('AAaa111!!!\n').allMet).toBe(false);
    expect(checkPassword('AAaa111!!!\n').hasControl).toBe(true);
  });
});

describe('allMet and strength', () => {
  it('a password that meets every rule', () => {
    expect(checkPassword('AB12!cd3ef').allMet).toBe(true);
    expect(passwordStrength('AB12!cd3ef')).toBe(5);
  });
  it('10 characters is the floor even when the classes are met', () => {
    expect(checkPassword('AAaa111!').allMet).toBe(false);
    expect(checkPassword('AAaa111!ab').allMet).toBe(true);
  });
  it('one rule short is not enough, for each of the five', () => {
    expect(checkPassword('Aaaa111!ab').allMet).toBe(false); // 1 upper
    expect(checkPassword('AAAa111!AB').allMet).toBe(false); // 1 lower
    expect(checkPassword('AAaa11!!ab').allMet).toBe(false); // 2 digits
    expect(checkPassword('AAaa1112ab').allMet).toBe(false); // no symbol
    expect(checkPassword('AAaa111!a').allMet).toBe(false); // 9 characters
  });
  it('strength is the number of rules met (0 to 5)', () => {
    expect(passwordStrength('AB')).toBe(1);
    expect(passwordStrength('ABcd')).toBe(2);
    expect(passwordStrength('ABcd123')).toBe(3);
    expect(passwordStrength('ABcd123!')).toBe(4);
    expect(passwordStrength('ABcd123!xy')).toBe(5);
  });
  it('the shape of the server made-up temporary password satisfies it', () => {
    expect(checkPassword('Ab3!Ab3&Ab3k').allMet).toBe(true);
  });
});
