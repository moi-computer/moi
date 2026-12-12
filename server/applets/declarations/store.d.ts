// Public remote store contract, reused internally and installed as `.moi/store.d.ts`.
declare module 'moi/store' {
  // The same value in the browser guess and in the server action of one call.
  export type StoreContext = { callId: string }

  const state: unique symbol
  // A store whose state has the type S.
  export type Store<S> = { readonly [state]?: S }

  type Reserved = 'load' | 'save' | 'dispose'
  type StateOf<Server> = Server extends { load: () => Promise<infer S> } ? S : never
  type ActionNames<Server> = Exclude<keyof Server, Reserved>
  // `name(state, input, ctx) => Promise<R>` on the server is `name(input) => Promise<R>` here.
  type Action<F> = F extends (state: never, ...rest: infer Rest) => infer R
    ? Rest extends [infer Input, ...unknown[]]
      ? (input: Input) => Promise<Awaited<R>>
      : () => Promise<Awaited<R>>
    : never
  type GuessOf<S, F> = F extends (state: never, ...rest: infer Rest) => unknown
    ? Rest extends [infer Input, ...unknown[]]
      ? (state: S, input: Input, ctx: StoreContext) => void
      : (state: S, input: undefined, ctx: StoreContext) => void
    : never

  // `server` is `import * as server from './name.store.server'`. `client` holds
  // the optional guesses: same names, sync, changing the state draft in place.
  export function createStore<Server>(definition: {
    server: Server
    client?: { [K in ActionNames<Server>]?: GuessOf<StateOf<Server>, Server[K]> }
  }): Store<StateOf<Server>> & { [K in ActionNames<Server>]: Action<Server[K]> }

  export type StoreView<T> =
    | { loaded: false; data: undefined; syncError?: string }
    | { loaded: true; data: T; syncError?: string }
  // The state on screen: the server's state plus this window's guesses.
  // Renders again only when the selected value changes. `loaded` never goes
  // back to false; `syncError` is set when the store cannot be read at all.
  export function useStore<S>(store: Store<S>): StoreView<S>
  export function useStore<S, T>(store: Store<S>, select: (state: S) => T): StoreView<T>

  export type StoreConnection = 'connecting' | 'open' | 'closed'
  // Actions reject while the connection is not open.
  export function useStoreConnection(store: Store<unknown>): StoreConnection

  // Pending and error state of one action, kept in this hook instance.
  // `run` never throws: a refusal lands in `error` and `run` resolves with undefined.
  export function useAction<Args extends unknown[], Result>(
    action: (...args: Args) => Promise<Result>
  ): {
    run: (...args: Args) => Promise<Result | undefined>
    isPending: boolean
    error?: string
  }
}
