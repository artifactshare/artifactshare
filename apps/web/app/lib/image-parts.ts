export function imageParts(form: FormData): File[] {
  return form.getAll('image').filter((part) => part instanceof File)
}

export function missingImagesField(missing: string[] = []) {
  return missing.length > 0 ? { missing_images: missing } : {}
}
