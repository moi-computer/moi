// Public remote store contract, reused internally and installed as `.moi/store.d.ts`.
declare module 'moi/store' {
  // The same value in the browser guess and in the server action of one call.
  export type StoreContext = { callId: string }

  // One step of a change, as Immer reports it.
  export type StorePatch = {
    op: 'add' | 'replace' | 'remove'
    path: (string | number)[]
    value?: unknown
  }

  // The default export of a `<name>.server.ts` file:
  //   export default { initial: { items: [] }, actions: { … } } satisfies StoreServer<State>
  export type StoreServer<S extends object> = {
    // The first state of a store that Moi keeps itself, in `.moi/data/`.
    initial?: S
    // Own storage, such as a database. Moi calls `load` when the store is first
    // needed. With `load`, each action writes its own change to the storage and
    // then makes the same change to `state`.
    load?: () => S | Promise<S>
    // Optional, only with `load`: instead of writing in the actions, write the
    // state here. Moi calls it after every action that changed the state.
    save?: (state: S, patches: StorePatch[]) => void | Promise<void>
    dispose?: () => void | Promise<void>
    // The only things a browser can call. Each changes `state` in place, may
    // return a JSON value to the caller, and throws to refuse.
    actions: Record<string, (state: S, input: never, ctx: StoreContext) => unknown>
  }

  const state: unique symbol
  // A store whose state has the type S.
  export type Store<S> = { readonly [state]?: S }

  type AnyServer = { actions: Record<string, unknown> }
  type StateOf<Server> = Server extends {
    actions: Record<string, (state: infer S, ...rest: never[]) => unknown>
  }
    ? S
    : never
  // `name(state, input, ctx) => R` on the server is `name(input) => Promise<R>` here.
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

  // `server` is `import server from './name.server'`. `guesses` holds the
  // optional browser versions of the actions: same names, sync, changing the
  // state draft in place.
  export function createStore<Server extends AnyServer>(
    server: Server,
    guesses?: { [K in keyof Server['actions']]?: GuessOf<StateOf<Server>, Server['actions'][K]> }
  ): Store<StateOf<Server>> & { [K in keyof Server['actions']]: Action<Server['actions'][K]> }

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
