import { AuditUnavailableError as LibraryAuditUnavailableError } from '@neburyx-kit/llm-runtime';
import { AuditUnavailableError } from '@neburyx/ee-ai-runtime';

export function isAuditUnavailableError(error: unknown): error is AuditUnavailableError | LibraryAuditUnavailableError {
  return error instanceof AuditUnavailableError || error instanceof LibraryAuditUnavailableError;
}
