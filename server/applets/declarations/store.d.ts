// Public live store contract, reused internally and installed as `.moi/store.d.ts`.
declare module 'moi/store' {
  // The same value in the optimistic update and in the server action of one call.
  export type StoreContext = { callId: string }

  type Actions<S> = Record<string, (state: S, input: never, ctx: StoreContext) => unknown>

  // What a `<name>.server.ts` file gives to `defineStore`.
  export type StoreDefinition<S, A> = {
    // Reads the state from the store's storage, such as a database or a JSON
    // file. Moi calls it when the store is first needed. Each action writes its
    // own change to the storage and then makes the same change to `state`.
    load: () => S | Promise<S>
    // The only things a browser can call. Each changes `state` in place, may
    // return a JSON value to the caller, and throws to refuse.
    actions: A & ThisType<A>
  }

  const state: unique symbol
  // A store whose state has the type S.
  export type Store<S> = { readonly [state]?: S }

  // `name(state, input, ctx) => R` on the server is `name(input) => Promise<R>` here.
  // An optional input stays optional.
  type Action<F> = F extends (state: never, ...rest: infer Rest) => infer R
    ? Rest extends []
      ? () => Promise<Awaited<R>>
      : Rest extends [infer Input, ...unknown[]]
        ? (input: Input) => Promise<Awaited<R>>
        : Rest extends [(infer Input)?, ...unknown[]]
          ? (input?: Input) => Promise<Awaited<R>>
          : never
    : never
  type OptimisticUpdate<S, F> = F extends (state: never, ...rest: infer Rest) => unknown
    ? Rest extends []
      ? (state: S, input: undefined, ctx: StoreContext) => void
      : Rest extends [infer Input, ...unknown[]]
        ? (state: S, input: Input, ctx: StoreContext) => void
        : Rest extends [(infer Input)?, ...unknown[]]
          ? (state: S, input: Input | undefined, ctx: StoreContext) => void
          : never
    : never

  type OptimisticUpdates<S, A> = { [K in keyof A]?: OptimisticUpdate<S, A[K]> }

  // Exported from a `<name>.server.ts` file, as `export default defineStore({ … })`.
  // A file that needs several stores exports them by name: `export const tags = …`.
  // The state type comes from what `load` returns.
  // An applet imports the result and uses it as the store:
  //   import todos from './todo.server'
  //   todos.add({ text })            calls the server action
  //   todos.optimistic({ add() {} }) optional optimistic updates, the browser
  //                                  versions of the actions: same names, sync,
  //                                  changing the state in place; shown to the
  //                                  caller until the server answers.
  export function defineStore<S extends object, A extends Actions<S>>(
    definition: StoreDefinition<S, A>
  ): Store<S> & { [K in keyof A]: Action<A[K]> } & {
    optimistic(updates: OptimisticUpdates<S, A> & ThisType<OptimisticUpdates<S, A>>): void
  }

  export type StoreView<T> =
    | { loaded: false; data: undefined; syncError?: string }
    | { loaded: true; data: T; syncError?: string }
  // The state on screen: the server's state plus this tab's optimistic updates.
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
