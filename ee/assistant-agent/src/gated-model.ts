import './tracing-guard-load.js';
import { AUDITED_MODEL_NAME } from '@neburyx-kit/llm-runtime';
import { BaseChatModel, type BaseChatModelCallOptions, type BindToolsInput } from '@langchain/core/language_models/chat_models';
import type { BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';

/** A model that asks first and then calls the one it holds, which writes the call's audit event. A copy made by binding tools asks too. */
class AskedChatModel extends BaseChatModel {
  /** The name the loop picks its profile by, as the model it holds has it. */
  readonly model_name = AUDITED_MODEL_NAME;

  constructor(
    private readonly held: BaseChatModel,
    private readonly ask: () => Promise<void>,
  ) {
    super({});
  }

  // fixed: the base class asks for it while it is being made, before the model it holds is set
  _llmType(): string {
    return 'audited';
  }

  override bindTools(tools: BindToolsInput[], kwargs?: Partial<BaseChatModelCallOptions>): AskedChatModel {
    if (this.held.bindTools === undefined) throw new Error('the model cannot call tools');
    return new AskedChatModel(this.held.bindTools(tools, kwargs) as BaseChatModel, this.ask);
  }

  async _generate(messages: BaseMessage[], options: this['ParsedCallOptions']): Promise<ChatResult> {
    await this.ask();
    const message = await this.held.invoke(messages, options.signal === undefined ? {} : { signal: options.signal });
    return { generations: [{ text: typeof message.content === 'string' ? message.content : '', message }] };
  }
}

/** `model` with `ask` awaited before each of its calls: a call `ask` refuses is never made, so it leaves no event and no record. */
export const askedBeforeEachCall = (model: BaseChatModel, ask: () => Promise<void>): BaseChatModel => new AskedChatModel(model, ask);
