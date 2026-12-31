import { type Language, language } from './language.ts'
import { en } from './records.en.ts'
import { type Records, ja } from './records.ja.ts'

const RECORDS: Record<Language, Records> = { ja, en }

export const records = () => RECORDS[language()]
export const ALL_RECORDS = Object.values(RECORDS)
