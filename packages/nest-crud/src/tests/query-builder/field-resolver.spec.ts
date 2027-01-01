import { Column, DataSource, Entity, JoinColumn, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';

import { BaseEntity } from '../../lib/base-entity';
import { CrudHidden } from '../../lib/decorator/crud-hidden.decorator';
import { resolveField, valueTypeOf } from '../../lib/helper/query-builder-helper';
import { CrudService } from '../../lib/service/crud-service';

class Address {
    @Column({ nullable: true }) city: string;
    @Column({ name: 'zip_code', nullable: true }) zip: string;
}

@Entity('fr_tag') class Tag extends BaseEntity { @Column() label: string; }

@Entity('fr_company')
class Company extends BaseEntity {
    @Column({ name: 'legal_name' }) legalName: string;
    @CrudHidden() @Column({ nullable: true }) taxId: string;
    @OneToMany(() => Person, (p: any) => p.company) people: any[];
}

@Entity('fr_person')
class Person extends BaseEntity {
    @Column({ name: 'full_name' }) fullName: string;
    @Column({ type: 'int', default: 0 }) age: number;
    @Column({ default: true }) active: boolean;
    @Column({ type: 'decimal', precision: 10, scale: 2, default: 0 }) balance: number;
    @Column({ type: 'simple-json', nullable: true }) meta: any;
    @Column(() => Address) address: Address;
    @CrudHidden() @Column({ nullable: true }) secret: string;
    @Column({ name: 'company_id', nullable: true }) companyId: string;
    @ManyToOne(() => Company, (c) => c.people) @JoinColumn({ name: 'company_id' }) company: Company;
    @ManyToMany(() => Tag) @JoinTable({ name: 'fr_person_tags' }) tags: Tag[];
}

describe('resolveField', () => {
    let ds: DataSource;
    const field = (path: string) => resolveField(ds.getMetadata(Person), path);

    beforeAll(async () => {
        ds = await new DataSource({ type: 'sqljs', entities: [Tag, Company, Person], synchronize: true } as any).initialize();
    });
    afterAll(() => ds.destroy());

    it('a root column: database name, alias, value type', () => {
        const f = field('fullName');
        expect([f.kind, f.alias, f.column!.databaseName, f.valueType, f.toMany, f.hidden]).toEqual(['column', 'Person', 'full_name', 'text', false, false]);
        expect(field('age').valueType).toBe('number');
        expect(field('balance').valueType).toBe('number');
        expect(field('active').valueType).toBe('boolean');
        expect(field('createdAt').valueType).toBe('date');
        expect(field('id').valueType).toBe('uuid');
        expect(field('meta').valueType).toBe('other');
    });

    it('an embedded column by its path', () => {
        const f = field('address.zip');
        expect([f.kind, f.alias, f.column!.propertyPath, f.relations.length]).toEqual(['column', 'Person', 'address.zip', 0]);
        expect(f.column!.databaseName).toBe('addressZip_code');
    });

    it('a column through a to-one relation', () => {
        const f = field('company.legalName');
        expect([f.kind, f.alias, f.column!.databaseName, f.toMany, f.relations.map((r) => r.propertyName)]).toEqual(['column', 'company', 'legal_name', false, ['company']]);
    });

    it('a column through to-many relations, and the alias of a nested path', () => {
        const company = resolveField(ds.getMetadata(Company), 'people.tags.label');
        expect([company.kind, company.alias, company.toMany]).toEqual(['column', 'people_tags', true]);
        expect(field('tags.label').toMany).toBe(true);
    });

    it('a relation path', () => {
        const f = resolveField(ds.getMetadata(Company), 'people.tags');
        expect([f.kind, f.alias, f.metadata.name, f.toMany]).toEqual(['relation', 'people_tags', 'Tag', true]);
        expect(field('company').kind).toBe('relation');
    });

    it('hidden at any step: a hidden column, and a hidden column behind a relation', () => {
        expect(field('secret').hidden).toBe(true);
        expect(field('company.taxId').hidden).toBe(true);
        expect(field('company.legalName').hidden).toBe(false);
    });

    it('unknown paths', () => {
        for (const path of ['nope', 'company.nope', 'nope.fullName', 'fullName.x', '', 'company.people.nope']) {
            expect(field(path).kind).toBe('unknown');
        }
        expect(resolveField(ds.getMetadata(Person), undefined as any).kind).toBe('unknown');
    });

    it('valueTypeOf reads declared type names', () => {
        const type = (t: any) => valueTypeOf({ type: t } as any);
        expect(['varchar', 'character varying', 'text', 'citext', 'char(3)'].map(type)).toEqual(Array(5).fill('text'));
        expect(type('uuid')).toBe('uuid');
        expect(['int', 'integer', 'bigint', 'int unsigned', 'decimal(10,2)', 'double precision', 'float8', 'money', 'unsigned big int'].map(type)).toEqual(Array(9).fill('number'));
        expect(['boolean', 'bool'].map(type)).toEqual(['boolean', 'boolean']);
        expect(['date', 'datetime', 'timestamp', 'timestamptz', 'timestamp with time zone', 'time'].map(type)).toEqual(Array(6).fill('date'));
        expect(['json', 'jsonb', 'simple-array', 'enum', 'point', 'interval'].map(type)).toEqual(Array(6).fill('other'));
    });

    it('an embedded column can be filtered, selected and sorted', async () => {
        const repo = ds.getRepository(Person);
        await repo.save([
            { fullName: 'A', address: { city: 'Pune', zip: '411' } },
            { fullName: 'B', address: { city: 'Agra', zip: '282' } },
        ] as any);
        const svc = new CrudService(repo);
        const list = await svc.findMany({
            where: JSON.stringify({ 'address.city': { $in: ['Pune', 'Agra'] } }),
            order: JSON.stringify({ 'address.city': 'ASC' }),
            select: JSON.stringify(['fullName', 'address.city']),
        } as any);
        expect(list.items.map((p: any) => [p.fullName, p.address.city])).toEqual([['B', 'Agra'], ['A', 'Pune']]);
        expect((await svc.findMany({ where: JSON.stringify({ 'address.zip': '411' }) } as any)).items.map((p) => p.fullName)).toEqual(['A']);
    });
});
