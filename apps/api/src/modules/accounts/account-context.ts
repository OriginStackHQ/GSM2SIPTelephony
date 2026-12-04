/** The authenticated account attached to a request by `AccountAuthGuard`. */
export interface AccountContext {
  id: string;
  authId: string;
  name: string;
}
