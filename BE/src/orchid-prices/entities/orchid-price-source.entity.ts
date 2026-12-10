import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../common/entities/base.entity';

@Entity({ name: 'orchid_price_sources' })
export class OrchidPriceSource extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 255 })
  name!: string;

  @Index({ unique: true })
  @Column({ type: 'text' })
  url!: string;

  @Column({ type: 'varchar', length: 30, name: 'source_type', default: 'website' })
  sourceType!: string;

  @Column({ type: 'text', name: 'price_scope', default: '' })
  priceScope!: string;

  @Column({ type: 'varchar', length: 255, name: 'default_species', nullable: true })
  defaultSpecies!: string | null;

  @Column({ type: 'boolean', default: true })
  enabled!: boolean;

  @Column({ type: 'uuid', name: 'created_by_account_id', nullable: true })
  createdByAccountId!: string | null;
}
