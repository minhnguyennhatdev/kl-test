import { Module } from '@nestjs/common';
import { CatalogueController } from '@modules/catalogue/catalogue.controller.js';
import { ICatalogueService } from '@modules/catalogue/catalogue.interface.js';
import {
  CatalogueRepository,
  CatalogueService,
} from '@modules/catalogue/catalogue.service.js';

/**
 * Reference data — dealerships, what they service, and whose cars they hold.
 * Separate from scheduling because none of it is a booking decision.
 */
@Module({
  controllers: [CatalogueController],
  providers: [CatalogueService, CatalogueRepository],
  exports: [ICatalogueService],
})
export class CatalogueModule {}
