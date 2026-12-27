import type { Metadata } from 'next';
import { IfoodReviewsHub } from '@/components/reviews/ifood-reviews-hub';

export const metadata: Metadata = {
  title: 'Avaliações iFood — Piloto Automático IA',
};

export default function AvaliacoesPage() {
  return <IfoodReviewsHub />;
}
