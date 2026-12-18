/**
 * Nomes estilizados das operações: apenas texto, sem imagens ou símbolos.
 * Componente compartilhado pela Home Executiva e pelo menu administrativo.
 */
import './BrandLogo.css';

export type OperationBrand = 'Samsung' | 'TIM' | 'Motorola';
type Props = { brand: OperationBrand; className?: string };

const names: Record<OperationBrand, string> = {
  Samsung: 'SAMSUNG',
  TIM: 'TIM',
  Motorola: 'motorola',
};

export default function BrandLogo({ brand, className = '' }: Props) {
  return (
    <span className={`brand-wordmark brand-wordmark--${brand.toLowerCase()} ${className}`.trim()}>
      {names[brand]}
    </span>
  );
}
