import { en } from './en.tsx'
import { type Text, ja } from './ja.tsx'
import { type Language, language } from './language.ts'

const TEXT: Record<Language, Text> = { ja, en }

export const t = () => TEXT[language()]
