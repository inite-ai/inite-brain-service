/**
 * Every HTTP route the service registers, read from the controllers' own
 * Nest metadata — no application is started. Shared by the specs that
 * hold the tenant / operator boundary (stranger-cannot.unit-spec.ts).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PLATFORM_OPERATOR_KEY } from '../../src/auth/platform-operator';

export const SRC = resolve(__dirname, '../../src');

export interface Route {
  /** `METHOD /path`, lower-cased path with no doubled or trailing slash. */
  id: string;
  path: string;
  controller: { name: string; prototype: object };
  handler: string;
  operatorOnly: boolean;
  guards: string[];
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') ? [full] : [];
  });
}

/** Files that declare a controller, found by the decorator and not by the file name. */
export function controllerFiles(): string[] {
  return sourceFiles(SRC).filter((f) => /^@Controller\(/m.test(readFileSync(f, 'utf8')));
}

const paths = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : [typeof v === 'string' ? v : ''];

const guardNames = (target: object): string[] =>
  (
    (Reflect.getMetadata(GUARDS_METADATA, target) as Array<{ name?: string }> | undefined) ?? []
  ).map((g) => g.name ?? '?');

export function normalise(path: string): string {
  const p = `/${path}`.toLowerCase().replace(/\/{2,}/g, '/');
  return p.length > 1 ? p.replace(/\/$/, '') : p;
}

export function allRoutes(): Route[] {
  const routes: Route[] = [];
  for (const file of controllerFiles()) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const exported of Object.values(mod)) {
      if (typeof exported !== 'function') continue;
      const prefix = Reflect.getMetadata(PATH_METADATA, exported) as unknown;
      if (prefix === undefined) continue;
      const controller = exported as unknown as Route['controller'];
      for (const handler of Object.getOwnPropertyNames(controller.prototype)) {
        const fn = (controller.prototype as Record<string, unknown>)[handler];
        if (typeof fn !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod | undefined;
        if (method === undefined) continue;
        for (const a of paths(prefix)) {
          for (const b of paths(Reflect.getMetadata(PATH_METADATA, fn))) {
            const path = normalise(`${a}/${b}`);
            routes.push({
              id: `${RequestMethod[method]} ${path}`,
              path,
              controller,
              handler,
              operatorOnly:
                Reflect.getMetadata(PLATFORM_OPERATOR_KEY, fn) === true ||
                Reflect.getMetadata(PLATFORM_OPERATOR_KEY, exported) === true,
              guards: [...guardNames(exported), ...guardNames(fn)],
            });
          }
        }
      }
    }
  }
  return routes.sort((x, y) => x.id.localeCompare(y.id));
}
