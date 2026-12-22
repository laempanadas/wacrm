import type { Metadata } from 'next';
import { FinanceHub } from '@/components/finance/finance-hub';

export const metadata: Metadata = {
  title: 'Financeiro, CMV & DRE',
};

export default function FinanceiroPage() {
  return <FinanceHub />;
}
