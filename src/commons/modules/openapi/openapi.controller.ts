import { Controller, Get } from '@nestjs/common';
import { buildOpenApiDocument } from '@commons/modules/openapi/openapi.document.js';
import { ROUTER } from '@configs/route.config.js';

@Controller()
export class OpenApiController {
  /** Built once: the schemas cannot change at runtime. */
  private readonly document = buildOpenApiDocument();

  @Get(ROUTER.OPENAPI)
  spec(): Record<string, unknown> {
    return this.document;
  }
}
