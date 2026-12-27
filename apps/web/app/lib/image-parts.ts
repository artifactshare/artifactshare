export function imageParts(form: FormData): File[] {
  return form.getAll('image').filter((part) => part instanceof File)
}
