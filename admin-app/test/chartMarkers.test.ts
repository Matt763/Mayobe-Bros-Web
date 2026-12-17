import { describe, it, expect } from 'vitest';
import { examMarkers } from '../src/renderer/charts/markers';

describe('examMarkers', () => {
  it('a whole year has the four seasons, each approximate', () => {
    const m = examMarkers('2027-01-01', '2027-12-31');
    expect(m).toHaveLength(4);
    expect(m.map((x) => x.name)).toEqual(['CSEE results', 'HESLB loan window', 'TCU applications', 'PSLE results']);
    for (const x of m) expect(x.note).toBe('Approximate. Check the official date.');
    expect(m[0]).toMatchObject({ from: '2027-01-20', to: '2027-01-31' });
  });
  it('December to February has CSEE results only', () => {
    const m = examMarkers('2026-12-01', '2027-02-01');
    expect(m.map((x) => x.name)).toEqual(['CSEE results']);
    expect(m[0].from).toBe('2027-01-20');
  });
  it('a season cut by the range is clipped to it', () => {
    const m = examMarkers('2027-01-25', '2027-03-01');
    expect(m[0]).toMatchObject({ name: 'CSEE results', from: '2027-01-25', to: '2027-01-31' });
  });
  it('two years give each season twice, in date order', () => {
    const m = examMarkers('2027-01-01', '2028-12-31');
    expect(m).toHaveLength(8);
    expect(m.map((x) => x.from)).toEqual([...m.map((x) => x.from)].sort());
  });
  it('a range between seasons has none', () => expect(examMarkers('2027-03-01', '2027-04-01')).toEqual([]));
});
