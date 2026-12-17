import {
  Component,
  DestroyRef,
  OnInit,
  inject,
  signal,
  PLATFORM_ID,
  ViewChild,
  computed,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { isPlatformBrowser } from '@angular/common';
import {
  EMPTY,
  Observable,
  Subscription,
  catchError,
  forkJoin,
  from,
  map,
  merge,
  of,
  shareReplay,
  switchMap,
  tap,
} from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ItemApiService } from '../../../services/item-api';
import { ToastService } from '../../../services/toast.service';
import { AppRouteReuseStrategy } from '../../../route-reuse-strategy';
import {
  AcquisitionType,
  ItemSituation,
  ItemConfigsApiResp,
  ItemDTO,
  ItemParentDTO,
  ItemIdentification,
  RESALE_STATUS_ID,
} from '../../../models/item.model';
import { CategoryDTO } from '../../../models/category.model';
import { ModalCategories } from './components/modal-categories/modal-categories';
import { ModalSubCategories } from './components/modal-subcategories/modal-subcategories';
import { ModalCamera } from './components/modal-camera/modal-camera';
import { ModalSelectFile } from './components/modal-select-file/modal-select-file';
import { OffcanvasHistoric } from './components/offcanvas-historic/offcanvas-historic';
import { shrinkImage } from './shrink-image';

/** Campos que a identificação por foto pode trocar, como estavam antes dela */
interface BeforeSuggestion {
  name: string;
  technicalDescription: string;
  category: CategoryDTO | null;
  subCategoryId: number | null;
  categoryLabel: string;
}

@Component({
  selector: 'app-item-edit',
  standalone: true,
  imports: [ReactiveFormsModule, ModalCategories, ModalSubCategories, ModalCamera, ModalSelectFile, OffcanvasHistoric],
  templateUrl: './item-edit.html',
  styleUrl: './item-edit.css',
})
export class ItemEdit implements OnInit {
  private fb = inject(FormBuilder);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private itemApi = inject(ItemApiService);
  private toastService = inject(ToastService);
  private platformId = inject(PLATFORM_ID);
  private reuseStrategy = inject(AppRouteReuseStrategy);
  private destroyRef = inject(DestroyRef);

  /** Configs (categorias, situações...) buscadas uma vez por instância e compartilhadas */
  private configs$!: Observable<void>;

  readonly RESALE_STATUS_ID = RESALE_STATUS_ID;

  // -------------------------------------------------------
  // State
  // -------------------------------------------------------
  isLoading = signal(true);
  isSaving = signal(false);
  isDeleting = signal(false);
  isInsert = signal(true);
  itemId = signal<number | null>(null);

  // Configs
  categories = signal<CategoryDTO[]>([]);
  situations = signal<ItemSituation[]>([]);
  acquisitionTypes = signal<AcquisitionType[]>([]);
  lastPurchaseStores = signal<string[]>([]);
  showStoreSuggestions = signal(false);
  /** Só o que foi digitado desde o foco: uma loja já preenchida não esconde as outras */
  private storeQuery = signal('');
  storeSuggestions = computed(() => {
    const query = this.normalizeStore(this.storeQuery());
    return this.lastPurchaseStores().filter((store) => {
      const name = this.normalizeStore(store);
      return name.includes(query) && name !== query;
    });
  });

  // Seleção de categoria/subcategoria
  selectedCategory = signal<CategoryDTO | null>(null);
  selectedSubCategoryId = signal<number | null>(null);
  categoryBtnLabel = signal('Selecionar Categoria');
  categoryError = signal('');
  situationError = signal('');
  acquisitionTypeError = signal('');
  purchaseValueError = signal('');

  // Imagem
  imageDataUrl = signal<string | null>(null);
  originalImageName = signal<string | null>(null); // nome do arquivo já salvo na API
  /** O que o usuário fez com a foto desde o carregamento — só isso é enviado à API ao salvar */
  private imageChange: 'none' | 'selected' | 'removed' = 'none';

  // Identificação por foto
  isIdentifying = signal(false);
  /** Sugestão aplicada ao formulário — alimenta o aviso com as dúvidas */
  identification = signal<ItemIdentification | null>(null);
  /** Continua valendo após "Desfazer": o servidor compara a sugestão com o que foi salvo */
  private identificationId: number | null = null;
  private beforeSuggestion: BeforeSuggestion | null = null;
  private identifySubscription?: Subscription;

  // Duplicação
  duplicatedFromName = signal<string | null>(null);

  // Nome original (edição) — usado para saber se o nome mudou e precisa checar duplicidade
  private originalName = signal<string | null>(null);
  isCheckingName = signal(false);
  duplicateNameCandidate = signal<string | null>(null);

  // Associação — controla se a seção aparece (em edição, só ao clicar no menu ou se já houver associação)
  showAssociationSection = signal(false);

  // Associação — este item associado a um item pai (ex: SSD associado a um Desktop)
  selectedParentItem = signal<ItemParentDTO | null>(null);
  showParentSearch = signal(false);
  parentSearchQuery = signal('');
  parentSearchResults = signal<ItemDTO[]>([]);
  isSearchingParent = signal(false);
  private parentSearchTimeout?: ReturnType<typeof setTimeout>;

  // Associação — itens associados a este item (só existe em edição)
  childItems = signal<ItemDTO[]>([]);
  showChildSearch = signal(false);
  childSearchQuery = signal('');
  childSearchResults = signal<ItemDTO[]>([]);
  isSearchingChild = signal(false);
  isAssociatingChild = signal(false);
  private childSearchTimeout?: ReturnType<typeof setTimeout>;

  form!: FormGroup;

  // -------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------
  ngOnInit() {
    if (!isPlatformBrowser(this.platformId)) return;

    this.form = this.fb.group({
      name: ['', [Validators.required, Validators.maxLength(249)]],
      technicalDescription: ['', Validators.maxLength(349)],
      acquisitionDate: [this.todayStr(), Validators.required],
      situationId: [null, Validators.required],
      acquisitionTypeId: [null, Validators.required],
      purchaseValue: [''],
      purchaseStore: ['', Validators.maxLength(99)],
      comment: ['', Validators.maxLength(349)],
      // campos condicionais de revenda
      resaleValue: [''],
      withdrawalDate: [this.todayStr()],
      // quantidade (só usada no insert)
      quantity: [1, [Validators.required, Validators.min(1), Validators.max(10)]],
    });

    // Configs e item são buscados em paralelo (antes era em série: configs → item).
    this.configs$ = this.itemApi.getConfigs().pipe(
      tap((configs) => this.applyConfigs(configs)),
      map(() => undefined),
      catchError(() => of(undefined)),
      shareReplay(1),
    );

    // switchMap cancela o carregamento anterior se a rota mudar no meio (ex.: duplicar item)
    this.route.queryParamMap
      .pipe(
        switchMap((params) => this.loadForId(params.get('x'))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  /** (Re)inicializa o formulário para o item da rota atual. Necessário porque o Angular
   * reaproveita a instância do componente ao navegar de /item/edit?x=N para /item/edit
   * (ex.: duplicar item), então isso não pode viver só no ngOnInit. */
  private loadForId(id: string | null): Observable<unknown> {
    this.isLoading.set(true);
    this.duplicatedFromName.set(null);
    this.imageDataUrl.set(null);
    this.originalImageName.set(null);
    this.imageChange = 'none';
    this.cancelIdentify();
    this.identification.set(null);
    this.identificationId = null;
    this.beforeSuggestion = null;
    this.originalName.set(null);
    this.showAssociationSection.set(false);
    this.selectedParentItem.set(null);
    this.showParentSearch.set(false);
    this.parentSearchQuery.set('');
    this.parentSearchResults.set([]);
    this.childItems.set([]);
    this.showChildSearch.set(false);
    this.childSearchQuery.set('');
    this.childSearchResults.set([]);

    if (id) {
      this.isInsert.set(false);
      this.itemId.set(Number(id));
      return this.loadItem(Number(id));
    }

    this.isInsert.set(true);
    this.itemId.set(null);
    return this.configs$.pipe(
      tap(() => {
        this.resetFormDefaults();
        const prefill = (history as any).state?.prefill;
        if (prefill) this.applyPrefill(prefill);
        this.isLoading.set(false);
      }),
    );
  }

  private resetFormDefaults() {
    this.form.reset({
      name: '',
      technicalDescription: '',
      acquisitionDate: this.todayStr(),
      situationId: null,
      acquisitionTypeId: null,
      purchaseValue: '',
      purchaseStore: '',
      comment: '',
      resaleValue: '',
      withdrawalDate: this.todayStr(),
      quantity: 1,
    });
    const noCategory = this.categories()[0] ?? null;
    this.selectedCategory.set(noCategory);
    this.selectedSubCategoryId.set(null);
    this.categoryBtnLabel.set(noCategory?.name ?? 'Selecionar Categoria');
    this.categoryError.set('');
    this.situationError.set('');
    this.acquisitionTypeError.set('');
    this.purchaseValueError.set('');
  }

  // -------------------------------------------------------
  // Carregamento
  // -------------------------------------------------------
  private applyConfigs(configs: ItemConfigsApiResp) {
    const noCategory: CategoryDTO = { id: -1, name: '[Sem Categoria]', color: '#2F9300' };
    this.categories.set([noCategory, ...configs.categories]);
    this.selectedCategory.set(noCategory);
    this.categoryBtnLabel.set(noCategory.name!);

    const noSituation: ItemSituation = { id: -1, name: 'Selecione' };
    this.situations.set([noSituation, ...configs.itemSituations]);

    const noAcqType: AcquisitionType = { id: -1, name: 'Selecione' };
    this.acquisitionTypes.set([noAcqType, ...configs.acquisitionTypes]);

    this.lastPurchaseStores.set(configs.lastPurchaseStores ?? []);
  }

  /** Busca configs, item e filhos em paralelo; a imagem vem logo após o item
   * (precisa do nome do arquivo) sem segurar a exibição do formulário. */
  private loadItem(id: number): Observable<unknown> {
    const children$ = this.itemApi.getChildren(id).pipe(
      tap((children) => {
        this.childItems.set(children ?? []);
        if ((children?.length ?? 0) > 0) this.showAssociationSection.set(true);
      }),
      catchError(() => EMPTY),
    );

    const item$ = forkJoin([this.configs$, this.itemApi.getById(id)]).pipe(
      switchMap(([, item]) => {
        this.applyItem(item);
        this.isLoading.set(false);
        if (!item.image1) return EMPTY;
        return this.itemApi.getImage(id, item.image1).pipe(
          tap((blob) => {
            const reader = new FileReader();
            reader.onload = () => {
              // não sobrescreve a foto se o usuário já trocou ou removeu durante o download
              if (this.imageChange === 'none') this.imageDataUrl.set(reader.result as string);
            };
            reader.readAsDataURL(blob);
          }),
          catchError(() => EMPTY),
        );
      }),
      catchError(() => {
        this.isLoading.set(false);
        return EMPTY;
      }),
    );

    return merge(item$, children$);
  }

  private applyItem(item: ItemDTO) {
    this.originalName.set(item.name ?? null);
    this.form.patchValue({
      name: item.name ?? '',
      technicalDescription: item.technicalDescription ?? '',
      acquisitionDate: item.acquisitionDate?.substring(0, 10) ?? this.todayStr(),
      situationId: item.situation?.id ?? null,
      acquisitionTypeId: item.acquisitionType?.id ?? null,
      purchaseValue: item.purchaseValue != null
        ? this.formatCurrencyInput(item.purchaseValue)
        : '',
      purchaseStore: item.purchaseStore ?? '',
      comment: item.comment ?? '',
      resaleValue: item.resaleValue != null
        ? this.formatCurrencyInput(item.resaleValue)
        : '',
      withdrawalDate: item.withdrawalDate
        ? item.withdrawalDate.substring(0, 10)
        : this.todayStr(),
    });

    // Categoria
    if (item.category?.id != null) {
      const cat = this.categories().find((c) => c.id === item.category!.id) ?? null;
      if (cat) {
        this.selectedCategory.set(cat);
        if (item.category.subCategory?.id != null) {
          this.selectedSubCategoryId.set(item.category.subCategory.id);
          this.categoryBtnLabel.set(
            `${cat.name}/${item.category.subCategory.name}`,
          );
        } else {
          this.categoryBtnLabel.set(cat.name ?? '');
        }
      }
    }

    // Imagem (o download é feito em loadItem)
    if (item.image1) this.originalImageName.set(item.image1);

    // Associação
    if (item.parentItem?.id != null) {
      this.selectedParentItem.set({ id: item.parentItem.id, name: item.parentItem.name });
      this.showAssociationSection.set(true);
    }
  }

  // -------------------------------------------------------
  // Categoria / Subcategoria
  // -------------------------------------------------------
  onSelectCategory(categoryId: number) {
    const cat = this.categories().find((c) => c.id === categoryId) ?? null;
    this.selectedCategory.set(cat);
    this.selectedSubCategoryId.set(null);
    this.categoryBtnLabel.set(cat?.name ?? '');
    this.categoryError.set('');
  }

  onShowSubCategory(categoryId: number) {
    const cat = this.categories().find((c) => c.id === categoryId) ?? null;
    this.selectedCategory.set(cat);
  }

  onSelectSubCategory(subCategoryId: number | null) {
    this.selectedSubCategoryId.set(subCategoryId);
    const cat = this.selectedCategory();
    if (subCategoryId != null) {
      const sub = cat?.subCategories?.find((s) => s.id === subCategoryId);
      this.categoryBtnLabel.set(`${cat?.name}/${sub?.name}`);
    } else {
      this.categoryBtnLabel.set(cat?.name ?? '');
    }
    this.categoryError.set('');
  }

  // -------------------------------------------------------
  // Loja
  // -------------------------------------------------------
  openStoreSuggestions() {
    this.storeQuery.set('');
    this.showStoreSuggestions.set(true);
  }

  onStoreInput(event: Event) {
    this.storeQuery.set((event.target as HTMLInputElement).value);
    this.showStoreSuggestions.set(true);
  }

  selectStore(store: string) {
    this.form.patchValue({ purchaseStore: store });
    this.showStoreSuggestions.set(false);
  }

  /** Fecha ao sair do campo, mas não quando o foco vai para uma sugestão (teclado) */
  onStoreFocusOut(event: FocusEvent) {
    const field = event.currentTarget as HTMLElement;
    if (!field.contains(event.relatedTarget as Node | null)) {
      this.showStoreSuggestions.set(false);
    }
  }

  /** "Atacadao" encontra "Atacadão" */
  private normalizeStore(value: string): string {
    return value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
  }

  // -------------------------------------------------------
  // Imagem
  // -------------------------------------------------------
  onImageSelected(dataUrl: string) {
    this.cancelIdentify();
    this.imageDataUrl.set(dataUrl);
    this.imageChange = 'selected';
  }

  deleteImage() {
    this.cancelIdentify();
    this.imageDataUrl.set(null);
    this.imageChange = 'removed';
  }

  openCamera() {
    if (!isPlatformBrowser(this.platformId)) return;
    const modalEl = document.getElementById('modalCamera');
    if (!modalEl) return;
    // Abre o modal e inicia a câmera via referência ao componente filho
    const modal = (window as any).bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
    // Dispara o evento de início de câmera após o modal abrir
    modalEl.addEventListener(
      'shown.bs.modal',
      () => {
        this.cameraRef?.startCamera();
      },
      { once: true },
    );
  }

  @ViewChild(ModalCamera) cameraRef?: ModalCamera;
  @ViewChild(OffcanvasHistoric) historicRef?: OffcanvasHistoric;

  openHistoric() {
    this.historicRef?.open();
  }

  // -------------------------------------------------------
  // Identificação por foto
  // -------------------------------------------------------
  identifyByPhoto() {
    const photo = this.imageDataUrl();
    if (!photo || this.isIdentifying()) return;

    this.isIdentifying.set(true);
    this.identifySubscription = from(shrinkImage(photo))
      .pipe(
        switchMap((blob) => this.itemApi.identify(blob)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (suggestion) => {
          this.isIdentifying.set(false);
          this.applySuggestion(suggestion);
        },
        error: (err) => {
          console.error('Erro ao identificar pela foto:', err);
          this.isIdentifying.set(false);
          this.toastService.showError(this.identifyErrorMessage(err), 8000);
        },
      });
  }

  /** A resposta de uma foto que já não está na tela não pode preencher o formulário. */
  private cancelIdentify() {
    this.identifySubscription?.unsubscribe();
    this.isIdentifying.set(false);
  }

  private applySuggestion(suggestion: ItemIdentification) {
    this.beforeSuggestion = {
      name: this.form.value.name,
      technicalDescription: this.form.value.technicalDescription,
      category: this.selectedCategory(),
      subCategoryId: this.selectedSubCategoryId(),
      categoryLabel: this.categoryBtnLabel(),
    };
    this.identificationId = suggestion.identificationId;

    this.form.patchValue({
      name: suggestion.name,
      // sem descrição na sugestão, a que já estava digitada fica
      ...(suggestion.technicalDescription
        ? { technicalDescription: suggestion.technicalDescription }
        : {}),
    });

    const category = this.categories().find((c) => c.id === suggestion.categoryId);
    if (category) {
      this.selectedCategory.set(category);
      const sub = category.subCategories?.find((s) => s.id === suggestion.subCategoryId);
      this.onSelectSubCategory(sub?.id ?? null);
    }

    this.identification.set(suggestion);
    // com uma foto alta, o aviso e os campos preenchidos podem ficar abaixo da dobra
    setTimeout(() => {
      document.getElementById('identifyBanner')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  undoSuggestion() {
    const before = this.beforeSuggestion;
    if (!before) return;

    this.form.patchValue({
      name: before.name,
      technicalDescription: before.technicalDescription,
    });
    this.selectedCategory.set(before.category);
    this.selectedSubCategoryId.set(before.subCategoryId);
    this.categoryBtnLabel.set(before.categoryLabel);
    this.identification.set(null);
    this.beforeSuggestion = null;
  }

  confidenceLabel(confidence: ItemIdentification['confidence']): string {
    return confidence === 'media' ? 'média' : confidence;
  }

  /** A API devolve o motivo como texto puro; páginas de erro de proxy não são mostradas. */
  private identifyErrorMessage(err: any): string {
    const message = err?.error;
    if ([400, 422, 429, 503].includes(err?.status) && typeof message === 'string'
      && message && !message.startsWith('<')) {
      return message;
    }
    return 'Não foi possível identificar pela foto. Tente novamente.';
  }

  // -------------------------------------------------------
  // Associação — este item associado a um item pai
  // -------------------------------------------------------
  toggleParentSearch() {
    this.showParentSearch.set(!this.showParentSearch());
    this.parentSearchQuery.set('');
    this.parentSearchResults.set([]);
  }

  /** Aberto pelo menu de 3 pontos (edição) — revela a seção e rola até ela */
  toggleAssociationSection() {
    this.showAssociationSection.set(true);
    if (isPlatformBrowser(this.platformId)) {
      setTimeout(() => {
        document.getElementById('assocSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  /** Em edição, a seção só aparece via menu (ou se já houver associação); no cadastro, sempre visível */
  get showAssociationForm(): boolean {
    if (this.isInsert()) return Number(this.form?.value?.quantity) <= 1;
    return this.showAssociationSection();
  }

  onParentSearchInput(event: Event) {
    const query = (event.target as HTMLInputElement).value;
    this.parentSearchQuery.set(query);

    if (this.parentSearchTimeout) clearTimeout(this.parentSearchTimeout);

    if (!query.trim()) {
      this.parentSearchResults.set([]);
      return;
    }

    this.parentSearchTimeout = setTimeout(() => {
      this.isSearchingParent.set(true);
      this.itemApi.getPaginatedSearch(1, { name: query }).subscribe({
        next: (results) => {
          this.isSearchingParent.set(false);
          const currentId = this.itemId();
          // só itens sem pai podem virar pai (limite de 2 níveis)
          this.parentSearchResults.set(
            results.filter((r) => r.id !== currentId && r.parentItem == null),
          );
        },
        error: () => this.isSearchingParent.set(false),
      });
    }, 350);
  }

  selectParentItem(item: ItemDTO) {
    if (item.id == null) return;
    this.selectedParentItem.set({ id: item.id, name: item.name ?? '' });
    this.showParentSearch.set(false);
    this.parentSearchQuery.set('');
    this.parentSearchResults.set([]);
  }

  clearParentItem() {
    this.selectedParentItem.set(null);
  }

  // -------------------------------------------------------
  // Associação — itens associados a este item
  // -------------------------------------------------------
  toggleChildSearch() {
    this.showChildSearch.set(!this.showChildSearch());
    this.childSearchQuery.set('');
    this.childSearchResults.set([]);
  }

  onChildSearchInput(event: Event) {
    const query = (event.target as HTMLInputElement).value;
    this.childSearchQuery.set(query);

    if (this.childSearchTimeout) clearTimeout(this.childSearchTimeout);

    if (!query.trim()) {
      this.childSearchResults.set([]);
      return;
    }

    this.childSearchTimeout = setTimeout(() => {
      this.isSearchingChild.set(true);
      this.itemApi.getPaginatedSearch(1, { name: query }).subscribe({
        next: (results) => {
          this.isSearchingChild.set(false);
          const currentId = this.itemId();
          const childIds = new Set(this.childItems().map((c) => c.id));
          // só itens sem pai e ainda não associados aqui aparecem como candidatos
          this.childSearchResults.set(
            results.filter((r) => r.id !== currentId && r.parentItem == null && !childIds.has(r.id)),
          );
        },
        error: () => this.isSearchingChild.set(false),
      });
    }, 350);
  }

  associateChild(item: ItemDTO) {
    const parentId = this.itemId();
    if (!parentId || item.id == null || this.isAssociatingChild()) return;

    this.isAssociatingChild.set(true);
    this.itemApi.setParentItem(item.id, parentId).subscribe({
      next: (updated) => {
        this.isAssociatingChild.set(false);
        this.childItems.update((list) => [updated, ...list]);
        this.showChildSearch.set(false);
        this.childSearchQuery.set('');
        this.childSearchResults.set([]);
        this.toastService.showSuccess('Item associado!');
      },
      error: (err) => {
        this.isAssociatingChild.set(false);
        this.toastService.showError(this.extractErrorMessage(err, 'Não foi possível associar o item.'));
      },
    });
  }

  removeChildAssociation(item: ItemDTO) {
    if (item.id == null || this.isAssociatingChild()) return;

    this.isAssociatingChild.set(true);
    this.itemApi.setParentItem(item.id, null).subscribe({
      next: () => {
        this.isAssociatingChild.set(false);
        this.childItems.update((list) => list.filter((c) => c.id !== item.id));
        this.toastService.showSuccess('Associação removida!');
      },
      error: (err) => {
        this.isAssociatingChild.set(false);
        this.toastService.showError(this.extractErrorMessage(err, 'Não foi possível remover a associação.'));
      },
    });
  }

  private extractErrorMessage(err: any, fallback: string): string {
    return err?.error?.error?.message || fallback;
  }

  // -------------------------------------------------------
  // Validação
  // -------------------------------------------------------
  private validate(): boolean {
    this.situationError.set('');
    this.categoryError.set('');
    this.acquisitionTypeError.set('');
    this.purchaseValueError.set('');
    let valid = true;

    const { situationId, acquisitionTypeId, purchaseValue } = this.form.value;

    const parsedValue = this.parseCurrency(purchaseValue);
    if (parsedValue !== null && parsedValue > 1_000_000) {
      this.purchaseValueError.set('Valor máximo permitido é R$ 1.000.000,00.');
      valid = false;
    }

    if (!situationId || situationId === -1) {
      this.situationError.set('Selecione uma situação válida.');
      valid = false;
    }
    if (!this.selectedCategory() || this.selectedCategory()!.id === -1) {
      this.categoryError.set('Selecione uma categoria válida.');
      valid = false;
    }
    if (!acquisitionTypeId || acquisitionTypeId === -1) {
      this.acquisitionTypeError.set('Selecione um tipo de aquisição válido.');
      valid = false;
    }
    if (this.form.invalid) valid = false;

    return valid;
  }

  // -------------------------------------------------------
  // Submit
  // -------------------------------------------------------
  async onSubmit() {
    if (!this.validate() || this.isSaving() || this.isCheckingName()) return;

    const name = this.form.value.name?.trim();
    const nameChanged = name && name !== this.originalName();

    if (nameChanged) {
      this.isCheckingName.set(true);
      this.itemApi.checkNameExists(name, this.itemId()).subscribe({
        next: (res) => {
          this.isCheckingName.set(false);
          if (res.exists) {
            this.duplicateNameCandidate.set(name);
            this.openDuplicateNameModal();
          } else {
            this.performSave();
          }
        },
        error: () => {
          this.isCheckingName.set(false);
          this.performSave();
        },
      });
    } else {
      this.performSave();
    }
  }

  private openDuplicateNameModal() {
    const modalEl = document.getElementById('modalConfirmDuplicateName');
    if (!modalEl) return;
    (window as any).bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }

  /** Confirma o cadastro/edição mesmo já existindo um item com o mesmo nome */
  confirmSaveWithDuplicateName() {
    const modalEl = document.getElementById('modalConfirmDuplicateName');
    if (modalEl) (window as any).bootstrap.Modal.getOrCreateInstance(modalEl).hide();
    this.performSave();
  }

  private performSave() {
    this.cancelIdentify();
    this.isSaving.set(true);

    const v = this.form.value;
    const isResale = Number(v.situationId) === RESALE_STATUS_ID;
    const quantity = Number(v.quantity) || 1;

    const payload: any = {
      name: v.name?.trim(),
      technicalDescription: v.technicalDescription?.trim() || null,
      acquisitionDate: v.acquisitionDate,
      situation: { id: Number(v.situationId) },
      acquisitionType: { id: Number(v.acquisitionTypeId) },
      purchaseValue: this.parseCurrency(v.purchaseValue),
      purchaseStore: v.purchaseStore?.trim() || null,
      comment: v.comment?.trim() || null,
      category: {
        id: this.selectedCategory()!.id,
        subCategory: this.selectedSubCategoryId() != null
          ? { id: this.selectedSubCategoryId() }
          : null,
      },
      resaleValue: isResale ? this.parseCurrency(v.resaleValue) : null,
      withdrawalDate: isResale ? v.withdrawalDate : null,
      parentItem: this.selectedParentItem() ? { id: this.selectedParentItem()!.id } : null,
    };

    const id = this.itemId();

    // Bulk insert: quantity > 1 e modo insert
    if (!id && quantity > 1) {
      this.itemApi.insertBulk(payload, quantity).subscribe({
        next: (result) => {
          this.toastService.showSuccess(`${result.count} itens cadastrados!`);
          this.reuseStrategy.invalidate('home');
          this.router.navigate(['/home']);
        },
        error: (err) => {
          console.error('Erro ao cadastrar itens:', err);
          this.toastService.showError('Erro ao cadastrar itens. Tente novamente.');
          this.isSaving.set(false);
        },
      });
      return;
    }

    const obs$ = id
      ? this.itemApi.update({ ...payload, id })
      : this.itemApi.insert(payload);

    obs$.subscribe({
      next: async (result: any) => {
        const savedId = id ?? result?.id;

        // Gerenciar imagem
        if (savedId) {
          this.linkIdentification(savedId);
          await this.handleImageUpload(savedId);
        }

        this.toastService.showSuccess(id ? 'Item atualizado!' : 'Item adicionado!');
        this.reuseStrategy.invalidate('home');
        this.router.navigate(['/home']);
      },
      error: (err) => {
        console.error('Erro ao salvar item:', err);
        this.toastService.showError('Erro ao salvar item. Tente novamente.');
        this.isSaving.set(false);
      },
    });
  }

  /** Só serve para avaliar as sugestões: não atrasa o salvamento nem incomoda se falhar. */
  private linkIdentification(itemId: number) {
    if (this.identificationId == null) return;

    this.itemApi.linkIdentification(this.identificationId, itemId).subscribe({
      error: (err) => console.warn('Sugestão não vinculada ao item:', err),
    });
    this.identificationId = null;
  }

  private async handleImageUpload(itemId: number): Promise<void> {
    const currentImage = this.imageDataUrl();
    const originalName = this.originalImageName();

    // Deletar imagem existente se foi removida
    if (this.imageChange === 'removed' && originalName) {
      await this.itemApi
        .deleteImage(itemId, originalName)
        .toPromise()
        .catch((err) => this.showImageError('removida', err));
      return;
    }

    // Fazer upload só se o usuário escolheu uma foto nova (base64 começa com "data:")
    if (this.imageChange === 'selected' && currentImage?.startsWith('data:')) {
      const [meta, base64] = currentImage.split(',');
      const mimeType = meta.split(':')[1].split(';')[0];
      await this.itemApi
        .uploadImage(itemId, base64, mimeType)
        .toPromise()
        .catch((err) => this.showImageError('enviada', err));
    }
  }

  /** O item já foi salvo quando a foto falha, então o erro precisa aparecer à parte. */
  private showImageError(action: 'enviada' | 'removida', err: any) {
    console.error(`A foto não foi ${action}:`, err);
    this.toastService.showError(
      `O item foi salvo, mas a foto não foi ${action} (erro ${err?.status ?? 'desconhecido'}).`,
      10000,
    );
  }

  duplicate() {
    const modalEl = document.getElementById('modalConfirmDuplicate');
    if (!modalEl) return;
    (window as any).bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }

  confirmDuplicate() {
    const modalEl = document.getElementById('modalConfirmDuplicate');
    if (modalEl) (window as any).bootstrap.Modal.getOrCreateInstance(modalEl).hide();

    const v = this.form.value;
    this.router.navigate(['/item/edit'], {
      state: {
        prefill: {
          name: v.name,
          technicalDescription: v.technicalDescription,
          situationId: v.situationId,
          acquisitionTypeId: v.acquisitionTypeId,
          purchaseValue: v.purchaseValue,
          purchaseStore: v.purchaseStore,
          comment: v.comment,
          resaleValue: v.resaleValue,
          withdrawalDate: v.withdrawalDate,
          categoryId: this.selectedCategory()?.id,
          subCategoryId: this.selectedSubCategoryId(),
          categoryLabel: this.categoryBtnLabel(),
          parentItem: this.selectedParentItem(),
        },
      },
    });
  }

  private applyPrefill(prefill: any) {
    this.duplicatedFromName.set(prefill.name ?? null);
    this.form.patchValue({
      name: prefill.name ?? '',
      technicalDescription: prefill.technicalDescription ?? '',
      acquisitionDate: this.todayStr(),
      situationId: prefill.situationId,
      acquisitionTypeId: prefill.acquisitionTypeId,
      purchaseValue: prefill.purchaseValue ?? '',
      purchaseStore: prefill.purchaseStore ?? '',
      comment: prefill.comment ?? '',
      resaleValue: prefill.resaleValue ?? '',
      withdrawalDate: prefill.withdrawalDate ?? this.todayStr(),
    });

    if (prefill.parentItem?.id != null) {
      this.selectedParentItem.set(prefill.parentItem);
    }

    if (prefill.categoryId != null) {
      const cat = this.categories().find((c) => c.id === prefill.categoryId) ?? null;
      if (cat) {
        this.selectedCategory.set(cat);
        this.selectedSubCategoryId.set(prefill.subCategoryId ?? null);
        this.categoryBtnLabel.set(prefill.categoryLabel ?? cat.name ?? '');
        this.categoryError.set('');
      }
    }
  }

  deleteItem() {
    if (this.isDeleting() || !this.itemId()) return;
    const modalEl = document.getElementById('modalConfirmDelete');
    if (!modalEl) return;
    (window as any).bootstrap.Modal.getOrCreateInstance(modalEl).show();
  }

  confirmDelete() {
    if (this.isDeleting() || !this.itemId()) return;
    this.isDeleting.set(true);

    const modalEl = document.getElementById('modalConfirmDelete');
    if (modalEl) (window as any).bootstrap.Modal.getOrCreateInstance(modalEl).hide();

    this.itemApi.delete(this.itemId()!).subscribe({
      next: () => {
        this.toastService.showSuccess('Item excluído!');
        this.reuseStrategy.invalidate('home');
        this.router.navigate(['/home']);
      },
      error: () => {
        this.toastService.showError('Erro ao excluir item. Tente novamente.');
        this.isDeleting.set(false);
      },
    });
  }

  goBack() {
    this.router.navigate(['/home']);
  }

  // -------------------------------------------------------
  // Helpers
  // -------------------------------------------------------
  get f() { return this.form.controls; }

  get isResale(): boolean {
    return Number(this.form.value.situationId) === RESALE_STATUS_ID;
  }

  private todayStr(): string {
    return new Date().toISOString().substring(0, 10);
  }

  /** Formata number → "1.234,56" (input pt-BR) */
  private formatCurrencyInput(value: number): string {
    return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  /** Converte "1.234,56" → 1234.56 */
  parseCurrency(input: string | null | undefined): number | null {
    if (!input?.trim()) return null;
    const clean = input.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(clean);
    return isNaN(n) ? null : n;
  }

  onQuantityInput(event: Event) {
    const el = event.target as HTMLInputElement;
    let val = parseInt(el.value, 10);
    if (isNaN(val) || val < 1) val = 1;
    if (val > 10) val = 10;
    el.value = String(val);
    this.form.get('quantity')?.setValue(val, { emitEvent: false });
  }

  /** Formata enquanto digita: apenas dígitos → centavos à esquerda */
  onCurrencyInput(event: Event) {
    const el = event.target as HTMLInputElement;
    const controlName = el.getAttribute('formControlName')!;
    let digits = el.value.replace(/\D/g, '');
    if (!digits) { this.form.get(controlName)?.setValue(''); return; }
    while (digits.length < 3) digits = '0' + digits;
    const dec = digits.slice(-2);
    let whole = parseInt(digits.slice(0, -2), 10).toString();
    whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const formatted = `${whole},${dec}`;
    this.form.get(controlName)?.setValue(formatted, { emitEvent: false });
    el.value = formatted;
  }
}
