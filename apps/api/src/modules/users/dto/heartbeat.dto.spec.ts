import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { HeartbeatDto } from './heartbeat.dto';

const errs = (body: object) => validateSync(plainToInstance(HeartbeatDto, body)).length;

describe('HeartbeatDto', () => {
  it('accepts no body or a 2-letter uppercase country', () => {
    expect(errs({})).toBe(0);
    expect(errs({ country: 'IN' })).toBe(0);
  });
  it('rejects anything else', () => {
    expect(errs({ country: 'in' })).toBe(1);
    expect(errs({ country: 'IND' })).toBe(1);
    expect(errs({ country: 'X1' })).toBe(1);
  });
});
