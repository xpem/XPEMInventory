/** Mesmo limite que o servidor usa: enviar maior só gasta o plano de dados do celular. */
const MAX_SIDE = 1568;
const QUALITY = 0.85;

/** Converte a foto em um JPEG de no máximo MAX_SIDE, já na rotação em que aparece na tela. */
export function shrinkImage(dataUrl: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onerror = () => reject(new Error('Imagem inválida.'));
    image.onload = () => {
      const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));

      const context = canvas.getContext('2d');
      if (!context) return reject(new Error('Canvas indisponível.'));

      // fundo branco para PNG com transparência, já que a saída é JPEG
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);

      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Falha ao converter a imagem.'))),
        'image/jpeg',
        QUALITY,
      );
    };
    image.src = dataUrl;
  });
}
