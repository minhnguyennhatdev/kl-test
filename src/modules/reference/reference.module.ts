import { Module } from '@nestjs/common';
import { ReferenceController } from '@modules/reference/reference.controller.js';
import { ReferenceRepository } from '@modules/reference/reference.repository.js';
import { ReferenceService } from '@modules/reference/reference.service.js';

/**
 * Reference data — dealerships, what they service, and whose cars they hold.
 * Separate from scheduling because none of it is a booking decision.
 */
@Module({
  controllers: [ReferenceController],
  providers: [ReferenceService, ReferenceRepository],
  exports: [ReferenceService],
})
export class ReferenceModule {}
