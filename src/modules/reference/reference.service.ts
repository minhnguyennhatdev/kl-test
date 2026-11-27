import type { Provider } from '@nestjs/common';
import { ReferenceRepositoryImplement } from '@modules/reference/implements/reference-repository.implement.js';
import { ReferenceServiceImplement } from '@modules/reference/implements/reference-service.implement.js';
import {
  IReferenceRepository,
  IReferenceService,
} from '@modules/reference/reference.interface.js';

export const ReferenceService: Provider = {
  provide: IReferenceService,
  useClass: ReferenceServiceImplement,
};

export const ReferenceRepository: Provider = {
  provide: IReferenceRepository,
  useClass: ReferenceRepositoryImplement,
};
