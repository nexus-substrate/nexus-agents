/** A native model preference belongs only to the CLI that enumerated it.
 * A resilient slot may resolve to a different transport. Never send a native
 * preference as a generic model pin to a gateway or another CLI.
 */
import type { CompletionRequest, IModelAdapter } from '../core/index.js';
import { queryModelAccessMode } from '../adapters/access-mode-support.js';
import type { CliName } from './types.js';

const preference = Symbol('native-model-preference');
interface PreferredRequest extends CompletionRequest {
  readonly [preference]?: { readonly cli: CliName; readonly id: string };
}

export function nativePreference(request: PreferredRequest, cli: string): string | undefined {
  const hint = request[preference];
  return request.model === undefined && hint?.cli === cli ? hint.id : undefined;
}

export function preferNativeModel(slot: IModelAdapter, cli: CliName, id: string): IModelAdapter {
  const bind = (request: CompletionRequest): PreferredRequest =>
    request.model === undefined ? { ...request, [preference]: { cli, id } } : request;
  const view: IModelAdapter & { readonly gatewayArm: unknown } = {
    get providerId() {
      return slot.providerId;
    },
    get gatewayArm() {
      return 'gatewayArm' in slot ? slot.gatewayArm : undefined;
    },
    get modelId() {
      const native = slot.providerId === cli || slot.providerId === `cli-${cli}`;
      return native && this.gatewayArm === undefined ? id : slot.modelId;
    },
    get capabilities() {
      return slot.capabilities;
    },
    complete: (request) => slot.complete(bind(request)),
    stream: (request) => slot.stream(bind(request)),
    countTokens: (text) => slot.countTokens(text),
    validateConfig: () => slot.validateConfig(),
    supportsAccessMode: (mode, signal) => queryModelAccessMode(slot, mode, signal),
  };
  return view;
}
