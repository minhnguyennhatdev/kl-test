import type { Provider } from '@nestjs/common';
import {
  ICatalogueRepository,
  ICatalogueService,
} from '@modules/catalogue/catalogue.interface.js';
import { CatalogueRepositoryImplement } from '@modules/catalogue/implements/catalogue-repository.implement.js';
import { CatalogueServiceImplement } from '@modules/catalogue/implements/catalogue-service.implement.js';

export const CatalogueService: Provider = {
  provide: ICatalogueService,
  useClass: CatalogueServiceImplement,
};

export const CatalogueRepository: Provider = {
  provide: ICatalogueRepository,
  useClass: CatalogueRepositoryImplement,
};
