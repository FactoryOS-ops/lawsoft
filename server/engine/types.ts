export type FieldType = 'text' | 'longtext' | 'number' | 'money' | 'date' | 'datetime' | 'enum' | 'multienum' | 'bool' | 'user' | 'link' | 'file' | 'computed';
export type Op = 'eq' | 'ne' | 'in' | 'not_in' | 'gt' | 'gte' | 'lt' | 'lte' | 'empty' | 'not_empty' | 'changed';
/** `field` is a field key, or `_state` for the workflow stage. `value` may be $today, $today+7, $today-1 or $me. */
export interface Condition { field: string; op: Op; value?: any }

export interface Entity { label: string; plural: string; icon?: string; title: string; sensitive?: boolean; order?: number; share_files_when?: string; links?: { label: string; url: string }[] }
export interface Field {
  key: string; entity: string; label: string; type: FieldType; order: number;
  required?: boolean; required_unless?: Condition; required_when?: Condition; default?: any; enum?: string; to?: string; help?: string;
  searchable?: boolean; filterable?: boolean; assigns?: boolean; formula?: string; result?: 'money' | 'number';
  min?: number; max?: number; max_length?: number; pattern?: string; pattern_help?: string; unique?: boolean;
}
export interface Relation { from: string; field: string; to: string; label_many: string; client_path?: boolean; scope_path?: boolean; order?: number }
export interface State { key: string; label: string; order: number; initial?: boolean; final?: boolean; require?: string[] }
export interface Transition { from: string; to: string; label?: string; roles: string[] }
export type ScopeKind = 'own' | 'assigned' | 'all';
export type Action = 'view' | 'create' | 'edit' | 'delete' | 'export';
export interface Permission { actions: Partial<Record<Action, ScopeKind | ScopeKind[]>>; hide?: string[]; readonly?: string[] }
export interface PortalRule { when?: Condition[]; fields: string[]; show_state?: boolean }
export type RuleAction =
  | { type: 'notify'; to: string[]; message: string; channels: string[] }
  | { type: 'set_field'; target?: string; field: string; value: any }
  | { type: 'create_record'; entity: string; values: Record<string, any> };
export interface Rule { label?: string; entity: string; on: 'created' | 'updated' | 'saved' | 'transition' | 'date'; to_state?: string; date_field?: string; offset_days?: number; when?: Condition[]; actions: RuleAction[] }
export interface Report { label: string; entity: string; roles: string[]; filters?: Condition[]; group_by?: string; totals?: { field?: string; fn: 'count' | 'sum'; label: string }[]; columns?: string[]; sort?: string }
export interface Template { label: string; entity: string; doc_type?: string; output: ('docx' | 'pdf')[]; roles: string[]; file?: string; docx_base64: string }
