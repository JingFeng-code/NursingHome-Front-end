import { CommonModule } from '@angular/common';
import { Component, OnInit, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { FormsModule } from '@angular/forms';

import {
  EmployeeApprovalService,
  ApprovalDetailDto,
  ApprovalLogDto,
} from '../../../services/employee/employee-approval.service';
import { EmployeeLeaveService } from '../../../services/employee/employee-leave.service';

type GroupKey = 'Agent' | 'Dept' | 'HR';
type GroupState = 'todo' | 'active' | 'done';
interface GroupStep {
  key: GroupKey;
  label: string;
  total: number;
  approved: number;
  state: GroupState;
  doneAt?: string | null;
}

@Component({
  selector: 'app-employeeapprovalflow',
  standalone: true,
  imports: [CommonModule, RouterModule, FormsModule],
  templateUrl: './employeeapprovalflow.component.html',
  styleUrl: './employeeapprovalflow.component.scss',
})
export class EmployeeapprovalflowComponent implements OnInit {
  /** 固定為請假單 */
  formType = 'Leave';
  formId = 0;
  approvalId = 0;

  loading = signal(false);
  err = signal<string>('');
  okMsg = signal<string>('');
  data = signal<ApprovalDetailDto | null>(null);

  isMine = false;
  groups: GroupStep[] = [];
  comment = '';

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private svc: EmployeeApprovalService,
    private leaveSvc: EmployeeLeaveService,
  ) { }

  ngOnInit(): void {
    // 路由：/erp/employeeapprovalflow/:formId/:approvalId
    this.formId = Number(this.route.snapshot.paramMap.get('formId') || 0);
    this.approvalId = Number(this.route.snapshot.paramMap.get('approvalId') || 0);
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.err.set('');

    this.svc.detail(this.formType, this.formId).subscribe({
      next: (d) => {
        this.data.set(d);

        if ((!this.approvalId || this.approvalId <= 0) && d?.approvalId) {
          this.approvalId = d.approvalId;
        }

        this.groups = this.buildGroups(d);

        this.leaveSvc.me().subscribe({
          next: (me) => {
            const meName = (me?.applicantName || '').trim();
            const apName = (d?.applicantName || '').trim();
            this.isMine = !!meName && !!apName && meName === apName;
            this.loading.set(false);
          },
          error: () => {
            this.isMine = false;
            this.loading.set(false);
          },
        });
      },
      error: (e) => {
        this.err.set(e?.error ?? '載入失敗');
        this.loading.set(false);
      },
    });
  }

  get canApprove(): boolean {
    const d = this.data();
    return !!d && (d.approvalId || 0) > 0;
  }

  private hasPending(d: ApprovalDetailDto | null = this.data()): boolean {
    if (!d?.logs?.length) return false;
    return d.logs.some((l) => l.approveStatus === 'Waiting');
  }

  get canCancel(): boolean {
    return this.isMine && this.hasPending() && !this.canApprove;
  }

  approve(): void {
    if (!this.canApprove) return;
    const currentId = this.data()!.approvalId;
    this.loading.set(true);
    this.svc.approve(currentId, { comment: this.comment || null }).subscribe({
      next: () => { this.okMsg.set('已簽核'); this.load(); },
      error: (e) => { this.err.set(e?.error ?? '簽核失敗'); this.loading.set(false); },
    });
  }

  reject(): void {
    if (!this.canApprove) return;
    if (!confirm('確定要退回嗎？')) return;

    const currentId = this.data()!.approvalId;
    this.loading.set(true);
    this.svc.reject(currentId, { comment: this.comment || null }).subscribe({
      next: () => { this.okMsg.set('已退回'); this.load(); },
      error: (e) => { this.err.set(e?.error ?? '退回失敗'); this.loading.set(false); },
    });
  }

  cancel(): void {
    if (!this.canCancel) return;
    if (!confirm('確定要抽單嗎？')) return;

    this.loading.set(true);
    this.svc.cancel(this.formType, this.formId).subscribe({
      next: () => { this.okMsg.set('已抽單'); this.load(); },
      error: (e) => { this.err.set(e?.error ?? '抽單失敗'); this.loading.set(false); },
    });
  }

  currentStepName(): string {
    const d = this.data();
    if (!d?.logs?.length) return '—';
    const id = d.approvalId && d.approvalId > 0 ? d.approvalId : this.approvalId;
    return d.logs.find((l) => l.approvalId === id)?.stepName ?? '—';
  }

  private buildGroups(d: ApprovalDetailDto | null): GroupStep[] {
    if (!d?.logs?.length) return [];
    const buckets: Record<GroupKey, ApprovalLogDto[]> = { Agent: [], Dept: [], HR: [] };

    for (const l of d.logs) {
      const key = this.normalizeRole(l);
      if (key) buckets[key].push(l);
    }

    const order: GroupKey[] = ['Agent', 'Dept', 'HR'];
    const result: GroupStep[] = [];

    for (const k of order) {
      const list = buckets[k];
      if (!list || list.length === 0) continue;

      const total = list.length;
      const approved = list.filter((x) => x.approveStatus === 'Approved').length;
      const anyWaiting = list.some((x) => x.approveStatus === 'Waiting');
      const doneAt =
        list
          .filter((x) => x.approveStatus === 'Approved' && !!x.approveDate)
          .map((x) => x.approveDate!)
          .sort()
          .slice(-1)[0] ?? null;

      let state: GroupState = 'todo';
      if (anyWaiting) state = 'active';
      else if (approved > 0) state = 'done';

      result.push({ key: k, label: this.labelOf(k), total, approved, state, doneAt });
    }

    return result;
  }

  private normalizeRole(l: ApprovalLogDto): GroupKey | null {
    const r = (l.role || '').trim().toLowerCase();
    const n = (l.stepName || '').trim();
    if (r === 'agent' || n.includes('代理')) return 'Agent';
    if (r === 'deptsupervisor' || n.includes('部門主管')) return 'Dept';
    if (r === 'hr' || n.includes('人資')) return 'HR';
    return 'Dept';
  }

  private labelOf(k: GroupKey): string {
    switch (k) {
      case 'Agent': return '職務代理人';
      case 'Dept': return '部門主管';
      case 'HR': return '人資覆核';
    }
  }

  trackByGroup = (_: number, g: GroupStep) => g.key;
}
