import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ReorderDto, SaveAutomationDto, SetStatusDto } from './auto-reply.dto';

const base = {
  media_scope: 'specific_media', ig_media_id: 'm1', trigger_type: 'keywords', keywords: [' pdf ', '', 'guide'],
  dm_text: '  Hi {{username}}  ', button_label: 'Check it out 🚀', destination_type: 'url', destination_url: ' https://example.com/x ',
};
const errors = (cls: never, v: object) => validateSync(plainToInstance(cls, v) as object).map((e) => e.property);

describe('auto-reply DTOs', () => {
  it('trims text and drops empty keywords', () => {
    const dto = plainToInstance(SaveAutomationDto, base);
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.keywords).toEqual(['pdf', 'guide']);
    expect(dto.dm_text).toBe('Hi {{username}}');
    expect(dto.destination_url).toBe('https://example.com/x');
    const odd = plainToInstance(SaveAutomationDto, { ...base, keywords: 'pdf', dm_text: 5 });
    expect(odd.keywords).toBe('pdf');
  });

  it('enforces limits', () => {
    expect(errors(SaveAutomationDto as never, { ...base, dm_text: 'x'.repeat(641) })).toContain('dm_text');
    expect(errors(SaveAutomationDto as never, { ...base, button_label: 'x'.repeat(21) })).toContain('button_label');
    expect(errors(SaveAutomationDto as never, { ...base, destination_url: 'javascript:alert(1)' })).toContain('destination_url');
    expect(errors(SaveAutomationDto as never, { ...base, public_replies: ['a', 'b', 'c', 'd', 'e'] })).toContain('public_replies');
    expect(errors(SetStatusDto as never, { status: 'deleted' })).toContain('status');
    expect(errors(ReorderDto as never, { ids: ['not-a-uuid'] })).toContain('ids');
  });
});
