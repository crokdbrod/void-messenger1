import type { ru } from './ru';

export interface PluralForms {
  one: string;
  few?: string;
  many?: string;
  other?: string;
}

type DeepSchema<T> = {
  [K in keyof T]: T[K] extends string
    ? string
    : T[K] extends { one: string }
      ? PluralForms
      : T[K] extends Record<string, unknown>
        ? DeepSchema<T[K]>
        : T[K];
};

export type TranslationSchema = DeepSchema<typeof ru>;

type Join<K, P> = K extends string ? (P extends string ? `${K}.${P}` : never) : never;

type StringLeafPaths<T> = {
  [K in keyof T]: T[K] extends string
    ? K & string
    : T[K] extends { one: string }
      ? never
      : T[K] extends Record<string, unknown>
        ? Join<K, StringLeafPaths<T[K]>>
        : never;
}[keyof T];

type PluralLeafPaths<T> = {
  [K in keyof T]: T[K] extends { one: string }
    ? K & string
    : T[K] extends Record<string, unknown>
      ? Join<K, PluralLeafPaths<T[K]>>
      : never;
}[keyof T];

export type TranslationKey = StringLeafPaths<TranslationSchema>;
export type PluralKey = PluralLeafPaths<TranslationSchema>;
