import { Module } from '@nestjs/common';
import { HarnessController } from '@commons/modules/openapi/harness.controller.js';
import { OpenApiController } from '@commons/modules/openapi/openapi.controller.js';

/** The two things a reviewer opens in a browser: the contract and the demo. */
@Module({ controllers: [OpenApiController, HarnessController] })
export class OpenApiModule {}
