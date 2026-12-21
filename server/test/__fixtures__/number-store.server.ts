import { defineStore } from 'moi/store'

// A state that is not an object or an array: opening it must fail with a clear message.
// @ts-expect-error The definition is wrong on purpose.
export default defineStore({ load: () => 0, actions: {} })
