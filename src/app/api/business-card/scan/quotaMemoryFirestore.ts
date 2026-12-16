/**
 * In-memory stand-in for the Firebase Admin Firestore client used by the scan
 * quota tests.
 *
 * Behavior below is taken from the Admin SDK this repo installs
 * (firebase-admin 13.5.0 → @google-cloud/firestore 7.11.3):
 *
 * - FieldValue.increment / serverTimestamp / delete / arrayUnion / arrayRemove
 *   sentinels expose `methodName` and apply as documented in
 *   node_modules/@google-cloud/firestore/build/src/field-value.js
 *   (increment: lines 134-167 and 367-398; serverTimestamp: 111-132 and
 *   321-360; delete: 90-109 and 280-314; arrayUnion: 169-196 and 412-435;
 *   arrayRemove: 197-224 and 460-483).
 * - runTransaction commits only after the callback resolves, rolls back when
 *   the callback throws, and retries aborted commits. Reads must happen before
 *   writes. See build/src/transaction.js lines 36, 95-97, 390-450, and
 *   582-604, and DEFAULT_MAX_TRANSACTION_ATTEMPTS in build/src/index.js:121.
 * - A query snapshot's `size` is the number of documents that match. The scan
 *   quota reads that property and nothing else.
 */

export const QUOTA_TEST_TOKEN = "synthetic-test-token";

export const quotaTestAuth: { uid: string } = {
  uid: "free-user-quota-test",
};

type DocRecord = {
  data: Record<string, unknown>;
  version: number;
};

type MemoryDb = ReturnType<typeof createMemoryFirestore>;

const RETRYABLE_TRANSACTION_CODES = new Set([1, 2, 4, 8, 10, 13, 14, 16]);
const MAX_TRANSACTION_ATTEMPTS = 5;
const READ_AFTER_WRITE =
  "Firestore transactions require all reads to be executed before all writes.";

function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

let singleton: MemoryDb | null = null;

export function getMemoryFirestore(): MemoryDb {
  if (!singleton) {
    singleton = createMemoryFirestore();
  }
  return singleton;
}

export function resetMemoryFirestore(): void {
  getMemoryFirestore().reset();
}

function createMemoryFirestore() {
  const docs = new Map<string, DocRecord>();
  const collectionGeneration = new Map<string, number>();

  function versionOf(path: string): number {
    return docs.get(path)?.version ?? 0;
  }

  function generationOf(collectionPath: string): number {
    return collectionGeneration.get(collectionPath) ?? 0;
  }

  function bump(path: string): void {
    const collectionPath = path.split("/").slice(0, -1).join("/");
    collectionGeneration.set(collectionPath, generationOf(collectionPath) + 1);
  }

  function clone<T>(value: T): T {
    if (typeof structuredClone === "function") {
      return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value)) as T;
  }

  function transformKind(value: unknown): string | null {
    if (
      value &&
      typeof value === "object" &&
      "methodName" in value &&
      typeof (value as { methodName?: unknown }).methodName === "string"
    ) {
      const name = (value as { methodName: string }).methodName;
      return name.startsWith("FieldValue.") ? name : null;
    }
    return null;
  }

  function isPlainObject(value: unknown): value is Record<string, unknown> {
    return (
      !!value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      !(value instanceof Date) &&
      transformKind(value) === null &&
      typeof (value as { toMillis?: unknown }).toMillis !== "function" &&
      typeof (value as { toDate?: unknown }).toDate !== "function"
    );
  }

  function applyTransform(previous: unknown, sentinel: object): unknown {
    const kind = transformKind(sentinel);
    if (kind === "FieldValue.delete") {
      return undefined;
    }
    if (kind === "FieldValue.serverTimestamp") {
      return new Date();
    }
    if (kind === "FieldValue.increment") {
      const operand = (sentinel as { operand: number }).operand;
      return typeof previous === "number" ? previous + operand : operand;
    }
    if (kind === "FieldValue.arrayUnion") {
      const elements = (sentinel as { elements: unknown[] }).elements;
      const base = Array.isArray(previous) ? [...previous] : [];
      for (const element of elements) {
        if (!base.some((existing) => Object.is(existing, element))) {
          base.push(element);
        }
      }
      return base;
    }
    if (kind === "FieldValue.arrayRemove") {
      const elements = (sentinel as { elements: unknown[] }).elements;
      if (!Array.isArray(previous)) {
        return [];
      }
      return previous.filter(
        (existing) => !elements.some((element) => Object.is(existing, element)),
      );
    }
    return sentinel;
  }

  function applyValue(previous: unknown, incoming: unknown): unknown {
    const kind = transformKind(incoming);
    if (kind) {
      return applyTransform(previous, incoming as object);
    }
    if (isPlainObject(incoming)) {
      const base = isPlainObject(previous) ? { ...previous } : {};
      for (const [key, value] of Object.entries(incoming)) {
        const next = applyValue(base[key], value);
        if (next === undefined && kindOfDelete(value)) {
          delete base[key];
        } else {
          base[key] = next as unknown;
        }
      }
      return base;
    }
    return clone(incoming);
  }

  function kindOfDelete(value: unknown): boolean {
    return transformKind(value) === "FieldValue.delete";
  }

  function setPath(
    target: Record<string, unknown>,
    path: string,
    incoming: unknown,
  ): void {
    const parts = path.split(".");
    let cursor: Record<string, unknown> = target;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      const next = cursor[part];
      if (!isPlainObject(next)) {
        cursor[part] = {};
      }
      cursor = cursor[part] as Record<string, unknown>;
    }
    const leaf = parts[parts.length - 1];
    const next = applyValue(cursor[leaf], incoming);
    if (next === undefined && kindOfDelete(incoming)) {
      delete cursor[leaf];
    } else {
      cursor[leaf] = next as unknown;
    }
  }

  function writeDocument(
    path: string,
    data: Record<string, unknown>,
    options: { merge?: boolean; mode: "set" | "update" | "create" | "delete" },
  ): void {
    const existing = docs.get(path);
    if (options.mode === "delete") {
      if (existing) {
        docs.delete(path);
        bump(path);
      }
      return;
    }
    if (options.mode === "update" && !existing) {
      const error = new Error(`No document to update: ${path}`);
      throw error;
    }
    if (options.mode === "create" && existing) {
      const error = new Error(`Document already exists: ${path}`);
      (error as { code?: number }).code = 6;
      throw error;
    }

    const base =
      options.mode === "set" && !options.merge
        ? {}
        : clone(existing?.data ?? {});

    for (const [key, value] of Object.entries(data)) {
      if (options.mode === "update" && key.includes(".")) {
        setPath(base, key, value);
      } else {
        const next = applyValue(base[key], value);
        if (next === undefined && kindOfDelete(value)) {
          delete base[key];
        } else {
          base[key] = next as unknown;
        }
      }
    }

    docs.set(path, {
      data: base,
      version: (existing?.version ?? 0) + 1,
    });
    bump(path);
  }

  function toMillis(value: unknown): number | null {
    if (value instanceof Date) {
      return value.getTime();
    }
    if (typeof value === "number") {
      return value;
    }
    if (value && typeof value === "object") {
      const stamped = value as {
        toMillis?: () => number;
        toDate?: () => Date;
      };
      if (typeof stamped.toMillis === "function") {
        return stamped.toMillis();
      }
      if (typeof stamped.toDate === "function") {
        return stamped.toDate().getTime();
      }
    }
    return null;
  }

  function compare(left: unknown, right: unknown): number {
    const leftMillis = toMillis(left);
    const rightMillis = toMillis(right);
    if (leftMillis !== null && rightMillis !== null) {
      return leftMillis - rightMillis;
    }
    if (typeof left === "string" && typeof right === "string") {
      return left < right ? -1 : left > right ? 1 : 0;
    }
    return 0;
  }

  function readField(data: Record<string, unknown>, field: string): unknown {
    return field.split(".").reduce<unknown>((cursor, part) => {
      if (!cursor || typeof cursor !== "object") {
        return undefined;
      }
      return (cursor as Record<string, unknown>)[part];
    }, data);
  }

  function matches(
    data: Record<string, unknown>,
    field: string,
    op: string,
    value: unknown,
  ): boolean {
    const actual = readField(data, field);
    switch (op) {
      case "==":
        return (
          compare(actual, value) === 0 &&
          (actual !== undefined || value === undefined)
        );
      case "!=":
        return compare(actual, value) !== 0;
      case "<":
        return compare(actual, value) < 0;
      case "<=":
        return compare(actual, value) <= 0;
      case ">":
        return compare(actual, value) > 0;
      case ">=":
        return compare(actual, value) >= 0;
      case "in":
        return (
          Array.isArray(value) &&
          value.some((item) => compare(actual, item) === 0)
        );
      case "not-in":
        return (
          Array.isArray(value) &&
          !value.some((item) => compare(actual, item) === 0)
        );
      case "array-contains":
        return (
          Array.isArray(actual) &&
          actual.some((item) => compare(item, value) === 0)
        );
      default:
        throw new Error(`Unsupported Firestore operator: ${op}`);
    }
  }

  function childDocs(
    collectionPath: string,
  ): Array<{ path: string; record: DocRecord }> {
    const prefix = `${collectionPath}/`;
    const found: Array<{ path: string; record: DocRecord }> = [];
    for (const [path, record] of docs) {
      if (!path.startsWith(prefix)) {
        continue;
      }
      const remainder = path.slice(prefix.length);
      if (!remainder || remainder.includes("/")) {
        continue;
      }
      found.push({ path, record });
    }
    return found;
  }

  class DocumentReference {
    constructor(readonly path: string) {}

    get id(): string {
      return this.path.split("/").pop() ?? "";
    }

    get firestore(): MemoryDb {
      return api;
    }

    collection(name: string): CollectionReference {
      return new CollectionReference(`${this.path}/${name}`);
    }

    async get(): Promise<DocumentSnapshot> {
      await tick();
      return snapshotFor(this.path);
    }

    async set(
      data: Record<string, unknown>,
      options?: { merge?: boolean },
    ): Promise<void> {
      await tick();
      writeDocument(this.path, data, { merge: options?.merge, mode: "set" });
    }

    async update(...args: unknown[]): Promise<void> {
      await tick();
      writeDocument(this.path, fieldsFromUpdateArgs(args), { mode: "update" });
    }

    async create(data: Record<string, unknown>): Promise<void> {
      await tick();
      writeDocument(this.path, data, { mode: "create" });
    }

    async delete(): Promise<void> {
      await tick();
      writeDocument(this.path, {}, { mode: "delete" });
    }
  }

  class DocumentSnapshot {
    constructor(
      readonly ref: DocumentReference,
      private readonly record: DocRecord | undefined,
    ) {}

    get id(): string {
      return this.ref.id;
    }

    get exists(): boolean {
      return this.record !== undefined;
    }

    data(): Record<string, unknown> | undefined {
      return this.record ? clone(this.record.data) : undefined;
    }

    get(field: string): unknown {
      if (!this.record) {
        return undefined;
      }
      return readField(this.record.data, field);
    }
  }

  function snapshotFor(path: string): DocumentSnapshot {
    return new DocumentSnapshot(new DocumentReference(path), docs.get(path));
  }

  class Query {
    constructor(
      readonly collectionPath: string,
      private readonly filters: Array<{
        field: string;
        op: string;
        value: unknown;
      }> = [],
      private readonly orders: Array<{
        field: string;
        direction: "asc" | "desc";
      }> = [],
      private readonly max: number | null = null,
    ) {}

    where(field: string, op: string, value: unknown): Query {
      return new Query(
        this.collectionPath,
        [...this.filters, { field, op, value }],
        this.orders,
        this.max,
      );
    }

    orderBy(field: string, direction: "asc" | "desc" = "asc"): Query {
      return new Query(
        this.collectionPath,
        this.filters,
        [...this.orders, { field, direction }],
        this.max,
      );
    }

    limit(max: number): Query {
      return new Query(this.collectionPath, this.filters, this.orders, max);
    }

    count() {
      return {
        get: async () => {
          const snapshot = await this.get();
          return { data: () => ({ count: snapshot.size }) };
        },
      };
    }

    async get(): Promise<QuerySnapshot> {
      await tick();
      return this.collect();
    }

    collect(): QuerySnapshot {
      let rows = childDocs(this.collectionPath).filter(({ record }) =>
        this.filters.every((filter) =>
          matches(record.data, filter.field, filter.op, filter.value),
        ),
      );
      if (this.orders.length > 0) {
        rows = [...rows].sort((left, right) => {
          for (const order of this.orders) {
            const diff = compare(
              readField(left.record.data, order.field),
              readField(right.record.data, order.field),
            );
            if (diff !== 0) {
              return order.direction === "desc" ? -diff : diff;
            }
          }
          return 0;
        });
      }
      if (this.max !== null) {
        rows = rows.slice(0, this.max);
      }
      const snapshots = rows.map(
        ({ path }) => snapshotFor(path) as DocumentSnapshot & { exists: true },
      );
      return new QuerySnapshot(snapshots);
    }
  }

  class QuerySnapshot {
    constructor(readonly docs: DocumentSnapshot[]) {}

    get size(): number {
      return this.docs.length;
    }

    get empty(): boolean {
      return this.docs.length === 0;
    }

    forEach(fn: (doc: DocumentSnapshot) => void): void {
      this.docs.forEach(fn);
    }
  }

  class CollectionReference extends Query {
    constructor(readonly path: string) {
      super(path);
    }

    get firestore(): MemoryDb {
      return api;
    }

    doc(id?: string): DocumentReference {
      const docId = id ?? crypto.randomUUID();
      return new DocumentReference(`${this.path}/${docId}`);
    }

    async add(data: Record<string, unknown>): Promise<DocumentReference> {
      const ref = this.doc();
      await ref.set(data);
      return ref;
    }
  }

  class Transaction {
    private readonly reads = new Map<string, number>();
    private readonly collectionReads = new Map<string, number>();
    private readonly writes: Array<() => void> = [];
    private wrote = false;

    async get(
      target: DocumentReference | Query,
    ): Promise<DocumentSnapshot | QuerySnapshot> {
      if (this.wrote) {
        throw new Error(READ_AFTER_WRITE);
      }
      await tick();
      if (target instanceof DocumentReference) {
        this.reads.set(target.path, versionOf(target.path));
        return snapshotFor(target.path);
      }
      this.collectionReads.set(
        target.collectionPath,
        generationOf(target.collectionPath),
      );
      const snapshot = target.collect();
      for (const doc of snapshot.docs) {
        this.reads.set(doc.ref.path, versionOf(doc.ref.path));
      }
      return snapshot;
    }

    set(
      ref: DocumentReference,
      data: Record<string, unknown>,
      options?: { merge?: boolean },
    ): this {
      this.queue(() =>
        writeDocument(ref.path, data, { merge: options?.merge, mode: "set" }),
      );
      return this;
    }

    update(ref: DocumentReference, ...args: unknown[]): this {
      this.queue(() =>
        writeDocument(ref.path, fieldsFromUpdateArgs(args), { mode: "update" }),
      );
      return this;
    }

    create(ref: DocumentReference, data: Record<string, unknown>): this {
      this.queue(() => writeDocument(ref.path, data, { mode: "create" }));
      return this;
    }

    delete(ref: DocumentReference): this {
      this.queue(() => writeDocument(ref.path, {}, { mode: "delete" }));
      return this;
    }

    commit(): void {
      for (const [path, version] of this.reads) {
        if (versionOf(path) !== version) {
          throw aborted();
        }
      }
      for (const [path, generation] of this.collectionReads) {
        if (generationOf(path) !== generation) {
          throw aborted();
        }
      }
      for (const write of this.writes) {
        write();
      }
    }

    private queue(write: () => void): void {
      this.wrote = true;
      this.writes.push(write);
    }
  }

  function aborted(): Error {
    const error = new Error("Transaction aborted due to a concurrent update");
    (error as { code?: number }).code = 10;
    return error;
  }

  function fieldsFromUpdateArgs(args: unknown[]): Record<string, unknown> {
    if (args.length === 1 && isPlainObject(args[0])) {
      return args[0];
    }
    const fields: Record<string, unknown> = {};
    for (let i = 0; i < args.length; i += 2) {
      fields[String(args[i])] = args[i + 1];
    }
    return fields;
  }

  const api = {
    collection(name: string) {
      return new CollectionReference(name);
    },
    doc(path: string) {
      return new DocumentReference(path);
    },
    async runTransaction<T>(
      updateFunction: (transaction: Transaction) => Promise<T>,
    ): Promise<T> {
      let lastError: unknown;
      for (let attempt = 0; attempt < MAX_TRANSACTION_ATTEMPTS; attempt++) {
        const transaction = new Transaction();
        try {
          const result = await updateFunction(transaction);
          transaction.commit();
          return result;
        } catch (error) {
          const code = (error as { code?: number }).code;
          lastError = error;
          if (code === undefined || !RETRYABLE_TRANSACTION_CODES.has(code)) {
            throw error;
          }
        }
      }
      throw lastError;
    },
    batch() {
      const writes: Array<() => void> = [];
      const batch = {
        set(
          ref: DocumentReference,
          data: Record<string, unknown>,
          options?: { merge?: boolean },
        ) {
          writes.push(() =>
            writeDocument(ref.path, data, {
              merge: options?.merge,
              mode: "set",
            }),
          );
          return batch;
        },
        update(ref: DocumentReference, ...args: unknown[]) {
          writes.push(() =>
            writeDocument(ref.path, fieldsFromUpdateArgs(args), {
              mode: "update",
            }),
          );
          return batch;
        },
        delete(ref: DocumentReference) {
          writes.push(() => writeDocument(ref.path, {}, { mode: "delete" }));
          return batch;
        },
        async commit() {
          await tick();
          for (const write of writes) {
            write();
          }
        },
      };
      return batch;
    },
    async getAll(...refs: DocumentReference[]) {
      await tick();
      return refs.map((ref) => snapshotFor(ref.path));
    },
    reset() {
      docs.clear();
      collectionGeneration.clear();
    },
  };

  return api;
}
