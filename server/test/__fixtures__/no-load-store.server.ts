import { defineStore } from 'moi/store'

// A store with nowhere to read its state from: opening it must fail with a clear message.
// @ts-expect-error The definition is wrong on purpose.
export default defineStore({ actions: {} })
