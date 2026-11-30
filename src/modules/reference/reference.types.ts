import type { ReferenceQueryDto } from '@modules/reference/dtos/reference.dto.js';

export interface ReferenceQuery {
  dealershipId?: string;
  filter: ReferenceQueryDto;
}
