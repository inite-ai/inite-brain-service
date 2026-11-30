import { Injectable } from '@nestjs/common';
import type { ReadToolDeps } from '../read-tools';
import { McpCoreDeps } from './core.deps';
import { ReadAnswerDeps } from './read-answer.deps';
import { ReadContextDeps } from './read-context.deps';

/** Everything registerReadTools reads with, as one bundle. */
@Injectable()
export class ReadFamilyDeps {
  constructor(
    readonly core: McpCoreDeps,
    readonly answer: ReadAnswerDeps,
    readonly context: ReadContextDeps,
  ) {}

  /**
   * The deps object registerReadTools takes. `entails` comes from the
   * caller: the NLI service is resolved per call through ModuleRef, and
   * that lookup stays in McpService, the one file the DI gate allows it in.
   */
  deps(entails: ReadToolDeps['entails']): ReadToolDeps {
    const { core, answer, context } = this;
    return {
      search: core.search,
      entities: core.entities,
      facts: core.facts,
      multiHop: answer.multiHop,
      synth: answer.synth,
      memoryDiff: context.signal.memoryDiff,
      predictor: context.signal.predictor,
      summarizer: answer.summarizer,
      embedderDescription: () => context.signal.embedderDescription(),
      sourceTurns: context.focus.sourceTurns,
      beliefs: context.focus.beliefs(),
      relevance: context.focus.relevance(),
      entails,
      gist: context.gist.gist(),
    };
  }
}
