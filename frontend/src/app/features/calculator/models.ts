export * from '../../../../../shared/calculator/models';
import { Selection, SheetPreview } from '../../../../../shared/calculator/models';
export interface ReportUpload {
  file: File;
  selection: Selection;
  preview: SheetPreview;
  valid: boolean;
}
