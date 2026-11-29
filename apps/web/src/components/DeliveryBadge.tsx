import type { WorkshopDeliveryType } from '@pe/shared';

/**
 * The label and tone for each delivery type, in one place so the list, the
 * calendar and the public page cannot drift apart.
 */
export const DELIVERY_LABELS: Record<WorkshopDeliveryType, string> = {
  inPerson: 'In person',
  virtual: 'Virtual',
  offSite: 'Off-site',
};

/** Human label for a delivery type, or null when staff have not set one. */
export function deliveryLabel(type: WorkshopDeliveryType | null | undefined): string | null {
  return type ? DELIVERY_LABELS[type] : null;
}

/**
 * A small badge naming how a workshop is delivered.
 *
 * Renders nothing when the type is null — most of the 2,600 migrated
 * workshops have no value, and an empty badge would be noise.
 */
export function DeliveryBadge({
  type,
  className = '',
}: {
  type: WorkshopDeliveryType | null | undefined;
  className?: string;
}) {
  if (!type) return null;
  return (
    <span className={`delivery-badge delivery-${type}${className ? ` ${className}` : ''}`}>
      {DELIVERY_LABELS[type]}
    </span>
  );
}
