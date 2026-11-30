import { Injectable } from '@nestjs/common';
import { PackToolsReaderService } from '../pack-tools-reader.service';
import { PackToolProxyService } from '../pack-tool-proxy.service';

/** The pack-declared tools: which packs a tenant runs, and the proxy for their external tools. */
@Injectable()
export class PackDeps {
  constructor(
    readonly reader: PackToolsReaderService,
    readonly proxy: PackToolProxyService,
  ) {}
}
