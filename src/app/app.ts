import {ChangeDetectionStrategy, Component} from '@angular/core';

import {BUILT_AT} from './build-info';
import {Viewer} from './viewer/viewer';

@Component({
  selector: 'app-root',
  imports: [Viewer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.html',
  host: {class: 'flex h-full flex-col'},
})
export class App {
  builtAt = new Date(BUILT_AT).toLocaleString();
}
